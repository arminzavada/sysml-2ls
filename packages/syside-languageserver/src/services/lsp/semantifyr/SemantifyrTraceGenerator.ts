import { AstUtils, type AstNode } from "langium";
import {
    isActionUsage,
    isAttributeUsage,
    isElementReference,
    isFeatureTyping,
    isOwningMembership,
    isPackage,
    isPartUsage,
    isSendActionUsage,
    isStateSubactionMembership,
    isStateUsage,
    isTransitionFeatureMembership,
    isTransitionUsage,
    isVerificationCaseDefinition,
    type ActionUsage,
    type Element,
    type Namespace,
    type SendActionUsage,
    type StateUsage,
    type TransitionUsage,
    type Type,
} from "#generated/ast.js";
import {
    exhibitReference,
    isLibraryFeature,
    resolveElementPath,
    transitionTarget,
} from "./SemantifyrElementPath.js";
import { entriesByOxsts, hashModelText, type SemantifyrNameEntry } from "./SemantifyrNameMap.js";
import { documentPath, reach } from "./SemantifyrReach.js";
import {
    SemantifyrTraceError,
    type SemantifyrReportCall,
    type SemantifyrReportObservation,
    type SemantifyrReportPropertyValue,
    type SemantifyrReportValue,
    type SemantifyrTraceInput,
} from "./SemantifyrTraceInput.js";

const root = "root";

// the annotations by which the semantic library says what an observed call or value means
const roles = {
    activeState: "semantifyr::sysml::traces::ActiveState",
    attributeValue: "semantifyr::sysml::traces::AttributeValue",
    itemSend: "semantifyr::sysml::traces::ItemSend",
    stateEntry: "semantifyr::sysml::traces::StateEntry",
    stepDuration: "semantifyr::sysml::traces::StepDuration",
    stepEnd: "semantifyr::sysml::traces::StepEnd",
    timeUnit: "semantifyr::sysml::traces::TimeUnit",
    transitionFiring: "semantifyr::sysml::traces::TransitionFiring",
};

interface TextNode {
    text: string;
    members: (TextNode | string)[];
    open?: boolean;
}

type Line = TextNode | string;

class Names {
    private readonly used = new Set<string>();

    constructor(private readonly inherited: ReadonlySet<string> = new Set()) {}

    indexed(base: string): string {
        let index = 1;
        while (this.taken(`${base}${index}`)) {
            index++;
        }
        return this.use(`${base}${index}`);
    }

    fresh(name: string): string {
        return this.taken(name) ? this.indexed(`${name}_`) : this.use(name);
    }

    private taken(name: string): boolean {
        return this.used.has(name) || this.inherited.has(name);
    }

    private use(name: string): string {
        this.used.add(name);
        return name;
    }
}

function featureNames(type: Element | undefined): Set<string> {
    if (!type) {
        return new Set();
    }
    return new Set(
        (type as Type).$meta
            .allFeatures()
            .flatMap((membership) => {
                return [membership.name, membership.shortName];
            })
            .nonNullable()
    );
}

function typeOf(element: Element): Element | undefined {
    return (element as Type).heritage?.find(isFeatureTyping)?.targetRef?.parts.at(-1)?.ref;
}

function lowerFirst(name: string): string {
    return name.charAt(0).toLowerCase() + name.slice(1);
}

function upperFirst(name: string): string {
    return name.charAt(0).toUpperCase() + name.slice(1);
}

function text(node: AstNode | undefined): string {
    return node?.$cstNode?.text.replace(/\s+/g, " ").trim() ?? "";
}

interface PartInstance {
    path: string;
    element: Element;
    index?: number;
    children: PartInstance[];
    states: StateInstance[];
    attributes: AttributeInstance[];
    name?: string;
}

interface AttributeInstance {
    path: string;
    element: Element;
}

interface StateInstance {
    path: string;
    element: Element;
    parallel: boolean;
    parent?: StateInstance;
    children: StateInstance[];
    observed: boolean;
    part: PartInstance;
    spans: Span[];
}

interface Span {
    state: StateInstance;
    start: number;
    end?: number;
    name: string;
    names: Names;
    occurrences: Span[];
    entrySends: SendRun[];
    exitSends: SendRun[];
    firings: Firing[];
}

interface Firing {
    step: number;
    transition: TransitionUsage;
    owner: Span;
    source: Span;
    target?: Span;
    sends: SendRun[];
    name: string;
}

interface SendRun {
    send: SendActionUsage;
    actions: ActionUsage[];
}

interface Located {
    entry: SemantifyrReportCall;
    location: string;
}

interface Fraction {
    numerator: bigint;
    denominator: bigint;
}

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
    return right === 0n ? left : greatestCommonDivisor(right, left % right);
}

function reduced(numerator: bigint, denominator: bigint): Fraction {
    const divisor = greatestCommonDivisor(numerator, denominator);
    return { numerator: numerator / divisor, denominator: denominator / divisor };
}

function parseFraction(value: number | string): Fraction {
    const [numerator, denominator = "1"] = String(value).split("/");
    return reduced(BigInt(numerator), BigInt(denominator));
}

function sum(fractions: Fraction[]): Fraction {
    return fractions.reduce(
        (total, fraction) => {
            return reduced(
                total.numerator * fraction.denominator + fraction.numerator * total.denominator,
                total.denominator * fraction.denominator
            );
        },
        { numerator: 0n, denominator: 1n }
    );
}

interface TimeUnit {
    amount: Fraction;
    symbol: string;
}

function parseTimeUnit(value: SemantifyrReportValue | undefined): TimeUnit | undefined {
    const match = typeof value === "string" ? /^([\d.]+) \[(\w+)\]$/.exec(value) : null;
    return match ? { amount: parseDecimal(match[1]), symbol: match[2] } : undefined;
}

function parseDecimal(text: string): Fraction {
    const [whole, decimals = ""] = text.split(".");
    return reduced(BigInt(`${whole}${decimals}`), 10n ** BigInt(decimals.length));
}

export class SemantifyrTraceGenerator {
    private readonly byOxsts: Map<string, SemantifyrNameEntry>;
    private readonly states = new Map<string, StateInstance>();
    private readonly verificationCase: Element;
    private readonly caseClass: string;
    private readonly subject: PartInstance;
    // the steps of the report, the initialization being the first
    private readonly calls: Located[][];
    private readonly values: SemantifyrReportPropertyValue[][];
    // the step of the source model each step of the report belongs to
    private readonly sourceSteps: number[] = [0];
    private readonly timeUnit: TimeUnit | undefined;
    private readonly roots = new Map<string, Namespace>();
    private readonly imports = new Set<string>();

    constructor(
        private readonly model: Namespace,
        private readonly input: SemantifyrTraceInput
    ) {
        const modelHash = hashModelText(AstUtils.getDocument(model).textDocument.getText());
        if (modelHash !== input.nameMap.modelHash) {
            throw new SemantifyrTraceError(
                "names.json.modelHash",
                `${input.nameMap.modelHash} does not match the model's ${modelHash}, the model changed after it was translated`
            );
        }
        for (const document of reach(model).documents.slice(1)) {
            this.roots.set(documentPath(model, document), document.parseResult.value as Namespace);
        }
        for (const [path, hash] of Object.entries(input.nameMap.documents ?? {})) {
            const root = this.roots.get(path);
            const location = `names.json.documents["${path}"]`;
            if (!root) {
                throw new SemantifyrTraceError(location, `'${path}' is no file the model reaches`);
            }
            const documentHash = hashModelText(AstUtils.getDocument(root).textDocument.getText());
            if (documentHash !== hash) {
                throw new SemantifyrTraceError(
                    location,
                    `${hash} does not match the file's ${documentHash}, the file changed after the model was translated`
                );
            }
        }
        this.byOxsts = entriesByOxsts(input.nameMap);
        const caseEntry = input.nameMap.entries.find((entry) => {
            return (
                entry.oxsts === input.verificationCase &&
                isVerificationCaseDefinition(this.resolve(entry))
            );
        });
        if (!caseEntry) {
            throw new SemantifyrTraceError(
                "report.json.verificationCase",
                `'${input.verificationCase}' is no verification case of the name map`
            );
        }
        this.verificationCase = this.element(caseEntry);
        this.caseClass = caseEntry.oxsts;
        const subjectEntry = input.nameMap.entries.find((entry) => {
            return entry.oxsts.startsWith(`${this.caseClass}::`) && entry.type !== undefined;
        });
        if (!subjectEntry) {
            throw new SemantifyrTraceError(
                "names.json.entries",
                `the case '${input.verificationCase}' has no subject`
            );
        }
        this.subject = this.buildPart(
            `${root}.${subjectEntry.oxsts.slice(this.caseClass.length + 2)}`,
            subjectEntry
        );
        const trace = input.trace;
        for (const { self } of this.withRole(roles.activeState, trace.absent)) {
            for (const state of this.descendants(this.stateAt(self, "report.json.trace.absent"))) {
                state.observed = false;
            }
        }
        this.calls = [
            flatten(trace.initial.calls, "report.json.trace.initial.calls"),
            ...trace.steps.map((step, index) => {
                return flatten(step.calls, `report.json.trace.steps[${index}].calls`);
            }),
        ];
        this.values = [
            trace.initial.state,
            ...trace.steps.map((step) => {
                return step.target;
            }),
        ].map((state) => {
            return [...trace.constants, ...trace.states[state].properties];
        });
        for (let step = 1; step < this.values.length; step++) {
            const ended = !this.valuesOf(roles.stepEnd, step - 1).includes(false);
            this.sourceSteps.push(this.sourceSteps[step - 1] + (ended ? 1 : 0));
        }
        this.timeUnit = parseTimeUnit(this.valuesOf(roles.timeUnit, 0)[0]);
    }

    private withRole<T extends SemantifyrReportObservation>(role: string, observations: T[]): T[] {
        const properties = this.input.trace.properties
            .filter((property) => {
                return hasRole(property, role);
            })
            .map((property) => {
                return property.property;
            });
        return observations.filter((observation) => {
            return properties.includes(observation.property);
        });
    }

    private valuesOf(role: string, step: number): SemantifyrReportValue[] {
        return this.withRole(role, this.values[step]).map((value) => {
            return value.value;
        });
    }

    private valueOf(role: string, path: string, step: number): SemantifyrReportValue | undefined {
        return this.withRole(role, this.values[step]).find((value) => {
            return value.self === path;
        })?.value;
    }

    private callsOf(role: string, step: number): Located[] {
        const transitions = this.input.trace.transitions
            .filter((transition) => {
                return hasRole(transition, role);
            })
            .map((transition) => {
                return transition.transition;
            });
        return this.calls[step].filter((call) => {
            return transitions.includes(call.entry.transition);
        });
    }

    private resolve(entry: SemantifyrNameEntry): Element | undefined {
        const root = entry.document === undefined ? this.model : this.roots.get(entry.document);
        return root ? resolveElementPath(root, entry.sysml.replace(/\[\d+\]$/, "")) : undefined;
    }

    private element(entry: SemantifyrNameEntry, location = "names.json.entries"): Element {
        const element = this.resolve(entry);
        if (!element) {
            throw new SemantifyrTraceError(
                location,
                `'${entry.sysml}' names no element of the model`
            );
        }
        return element;
    }

    // the entries one segment below an OXSTS qualified name, each once
    private members(scope: string): SemantifyrNameEntry[] {
        const seen = new Set<string>();
        return this.input.nameMap.entries.filter((entry) => {
            const rest = entry.oxsts.slice(scope.length + 2);
            if (
                !entry.oxsts.startsWith(`${scope}::`) ||
                rest.includes("::") ||
                seen.has(entry.oxsts)
            ) {
                return false;
            }
            seen.add(entry.oxsts);
            return true;
        });
    }

    // a class and the classes it inherits from, which the class entries name as their types
    private lineage(className: string): string[] {
        const chain: string[] = [];
        for (
            let current: string | undefined = className;
            current !== undefined && !chain.includes(current);
            current = this.byOxsts.get(current)?.type
        ) {
            chain.push(current);
        }
        return chain;
    }

    private buildPart(path: string, entry: SemantifyrNameEntry): PartInstance {
        const index = /\[(\d+)\]$/.exec(entry.sysml)?.[1];
        const part: PartInstance = {
            path,
            element: this.element(entry),
            index: index === undefined ? undefined : Number(index),
            children: [],
            states: [],
            attributes: [],
        };
        // a redefinition takes the place of the member it redefines
        const members = new Map<string, SemantifyrNameEntry>();
        for (const scope of this.lineage(entry.type!).reverse()) {
            for (const member of this.members(scope)) {
                members.set(member.oxsts.slice(scope.length + 2), member);
            }
        }
        for (const [name, member] of members) {
            const element = this.element(member);
            const memberPath = `${path}.${name}`;
            if (isPartUsage(element) && member.type !== undefined) {
                part.children.push(this.buildPart(memberPath, member));
            } else if (isAttributeUsage(element)) {
                part.attributes.push({ path: memberPath, element });
            } else if (isStateUsage(element) && !exhibitReference(element)) {
                const definition = member.type !== undefined ? typeOf(element) : undefined;
                part.states.push(
                    this.buildState(
                        memberPath,
                        member.type ?? member.oxsts,
                        element,
                        part,
                        undefined,
                        definition
                    )
                );
            }
        }
        return part;
    }

    private buildState(
        path: string,
        scope: string,
        element: Element,
        part: PartInstance,
        parent?: StateInstance,
        definition?: Element
    ): StateInstance {
        const state: StateInstance = {
            path,
            element,
            parallel: Boolean(((definition ?? element) as StateUsage).isParallel),
            parent,
            children: [],
            observed: true,
            part,
            spans: [],
        };
        this.states.set(path, state);
        for (const member of this.members(scope)) {
            const child = this.element(member);
            if (isStateUsage(child)) {
                const name = member.oxsts.slice(scope.length + 2);
                state.children.push(
                    this.buildState(`${path}.${name}`, member.oxsts, child, part, state)
                );
            }
        }
        return state;
    }

    // the element an instance path names, read through the name map, with the instance path of every prefix
    private resolveInstance(
        path: string,
        location: string
    ): { element: Element; prefixes: string[] } {
        const [head, ...segments] = path.split(".");
        if (head !== root) {
            throw new SemantifyrTraceError(location, `'${path}' does not start at '${root}'`);
        }
        let scopes = [this.caseClass];
        let element: Element = this.verificationCase;
        const prefixes = [root];
        for (const segment of segments) {
            const entry = scopes
                .map((scope) => {
                    return this.byOxsts.get(`${scope}::${segment}`);
                })
                .find((candidate) => {
                    return candidate !== undefined;
                });
            if (!entry) {
                throw new SemantifyrTraceError(
                    location,
                    `'${segment}' of '${path}' is in no entry of the name map`
                );
            }
            element = this.element(entry, location);
            scopes =
                entry.type === undefined
                    ? [entry.oxsts]
                    : [entry.oxsts, ...this.lineage(entry.type)];
            prefixes.push(`${prefixes.at(-1)}.${segment}`);
        }
        return { element, prefixes };
    }

    private stateAt(path: string | undefined, location: string): StateInstance {
        const state = path === undefined ? undefined : this.states.get(path);
        if (!state) {
            throw new SemantifyrTraceError(location, `'${path}' is no state of the subject`);
        }
        return state;
    }

    private descendants(state: StateInstance): StateInstance[] {
        return [
            state,
            ...state.children.flatMap((child) => {
                return this.descendants(child);
            }),
        ];
    }

    // the states of the state machine `state` belongs to
    private machine(state: StateInstance): StateInstance[] {
        return state.parent ? this.machine(state.parent) : this.descendants(state);
    }

    // the state a transition of `owner` names
    private stateOf(element: Element | undefined, owner: StateInstance): StateInstance | undefined {
        return this.machine(owner).find((state) => {
            return state.element === element;
        });
    }

    generate(): string {
        const entered = this.calls.map((_, step) => {
            return new Set(
                this.callsOf(roles.stateEntry, step).map(({ entry, location }) => {
                    return this.stateAt(entry.self, `${location}.self`);
                })
            );
        });
        for (const state of this.states.values()) {
            let current: Span | undefined;
            entered.forEach((states, step) => {
                const active = this.valueOf(roles.activeState, state.path, step) === true;
                if (current && (!active || states.has(state))) {
                    current.end = step;
                    current = undefined;
                }
                if (active && !current) {
                    current = {
                        state,
                        start: step,
                        name: "",
                        names: new Names(featureNames(state.element)),
                        occurrences: [],
                        entrySends: [],
                        exitSends: [],
                        firings: [],
                    };
                    state.spans.push(current);
                }
            });
        }
        for (const part of preorder(this.subject)) {
            for (const span of performances(part)) {
                span.name = span.state.element.declaredName ?? "state";
                this.nest(span);
            }
        }
        const firings = this.calls.flatMap((_, step) => {
            const firingsOfStep = this.callsOf(roles.transitionFiring, step).flatMap((call) => {
                return this.firing(step, call) ?? [];
            });
            for (const call of this.callsOf(roles.itemSend, step)) {
                this.placeSend(step, call, firingsOfStep);
            }
            return firingsOfStep;
        });
        return this.render(firings);
    }

    private spanAt(
        state: StateInstance | undefined,
        step: number,
        which: "start" | "end" | "during"
    ): Span | undefined {
        return state?.spans.find((span) => {
            if (which === "start") {
                return span.start === step;
            }
            if (which === "end") {
                return span.end === step;
            }
            return span.start <= step && (span.end === undefined || span.end > step);
        });
    }

    // the occurrences inside an occurrence, named in time order
    private nest(span: Span): void {
        const state = span.state;
        for (const child of state.children) {
            for (const childSpan of child.spans) {
                const inside =
                    childSpan.start >= span.start &&
                    (span.end === undefined ||
                        childSpan.start < span.end ||
                        (childSpan.start === span.start && childSpan.end === span.end));
                if (!inside) {
                    continue;
                }
                span.occurrences.push(childSpan);
            }
        }
        span.occurrences.sort((left, right) => {
            return left.start - right.start;
        });
        for (const occurrence of span.occurrences) {
            const declared = occurrence.state.element.declaredName ?? "state";
            occurrence.name = state.parallel ? declared : span.names.indexed(lowerFirst(declared));
            this.nest(occurrence);
        }
    }

    // undefined where the report leaves out whether the states of the firing are active
    private firing(step: number, { entry, location }: Located): Firing | undefined {
        const transition = this.resolveInstance(entry.self, `${location}.self`).element;
        if (!isTransitionUsage(transition)) {
            throw new SemantifyrTraceError(`${location}.self`, `'${entry.self}' is no transition`);
        }
        const ownerState = this.stateAt(
            entry.self.slice(0, entry.self.lastIndexOf(".")),
            `${location}.self`
        );
        const sourceState = Object.values(entry.arguments)
            .map((argument) => {
                return this.states.get(String(argument));
            })
            .find((state) => {
                return state !== undefined;
            });
        if (!sourceState) {
            throw new SemantifyrTraceError(
                `${location}.self`,
                `the report names no state that '${entry.self}' leaves`
            );
        }
        const targetElement = transitionTarget(transition);
        const targetState = this.stateOf(targetElement, ownerState);
        if ([ownerState, sourceState, targetState].some((state) => state?.observed === false)) {
            return undefined;
        }
        // a library may keep the source or the target active through the firing
        const source =
            this.spanAt(sourceState, step, "end") ?? this.spanAt(sourceState, step, "during");
        const target =
            this.spanAt(targetState, step, "start") ?? this.spanAt(targetState, step, "during");
        if (!source || (!target && !isLibraryFeature(targetElement, "done", transition))) {
            throw new SemantifyrTraceError(
                `${location}.self`,
                `the source of '${entry.self}' is not active before this step or its target not after it`
            );
        }
        const owner =
            this.spanAt(ownerState, step - 1, "during") ?? this.spanAt(ownerState, step, "during");
        if (!owner) {
            throw new SemantifyrTraceError(
                `${location}.self`,
                `the state declaring '${entry.self}' is not active in the states`
            );
        }
        const sourceName = source.state.element.declaredName ?? "state";
        const name = owner.names.indexed(
            transition.declaredName !== undefined
                ? lowerFirst(transition.declaredName)
                : `${lowerFirst(sourceName)}To${upperFirst(target?.state.element.declaredName ?? "done")}`
        );
        const firing: Firing = { step, transition, owner, source, target, sends: [], name };
        owner.firings.push(firing);
        return firing;
    }

    // a send belongs to the entry, exit or effect its action is part of, read from the send action's path
    private placeSend(step: number, { entry, location }: Located, firings: Firing[]): void {
        const { element, prefixes } = this.resolveInstance(entry.self, `${location}.self`);
        if (!isSendActionUsage(element)) {
            throw new SemantifyrTraceError(`${location}.self`, `'${entry.self}' is no send action`);
        }
        const actions: ActionUsage[] = [];
        let current: AstNode | undefined = element.$container;
        while (
            current &&
            !isStateSubactionMembership(current) &&
            !isTransitionFeatureMembership(current)
        ) {
            if (isActionUsage(current)) {
                actions.unshift(current);
            }
            current = current.$container;
        }
        const run: SendRun = { send: element, actions };
        const state = [...prefixes]
            .reverse()
            .map((prefix) => {
                return this.states.get(prefix);
            })
            .find((candidate) => {
                return candidate !== undefined;
            });
        if (state?.observed === false) {
            return;
        }
        if (isTransitionFeatureMembership(current)) {
            const transition = current.$container;
            const firing = firings.find((candidate) => {
                return candidate.transition === transition && candidate.owner.state === state;
            });
            if (!firing) {
                // a firing is left out with its sends where a state of it is
                if (state && this.machine(state).some(({ observed }) => !observed)) {
                    return;
                }
                throw new SemantifyrTraceError(
                    `${location}.self`,
                    `'${entry.self}' ran in the effect of a transition that did not fire`
                );
            }
            firing.sends.push(run);
            return;
        }
        if (isStateSubactionMembership(current)) {
            const kind = current.kind;
            const span = this.spanAt(state, step, kind === "entry" ? "start" : "end");
            if (!span) {
                throw new SemantifyrTraceError(
                    `${location}.self`,
                    `'${entry.self}' ran in the ${kind} action of a state the states do not ${kind === "entry" ? "enter" : "leave"} in this step`
                );
            }
            (kind === "entry" ? span.entrySends : span.exitSends).push(run);
            return;
        }
        throw new SemantifyrTraceError(
            `${location}.self`,
            `'${entry.self}' ran outside an entry, exit or effect`
        );
    }

    // the time that passed in a step of the source model, in the library's time units
    private elapsed(sourceStep: number): Fraction {
        return sum(
            this.input.trace.steps.flatMap(({ elapsed }, index) => {
                const step = index + 1;
                if (this.sourceSteps[step] !== sourceStep) {
                    return [];
                }
                const stated = this.valuesOf(roles.stepDuration, step)[0];
                return [
                    parseFraction(
                        typeof stated === "number" || typeof stated === "string" ? stated : elapsed
                    ),
                ];
            })
        );
    }

    private duration(slice: string, elapsed: Fraction): string[] {
        if (!this.timeUnit) {
            return [];
        }
        const { amount, symbol } = this.timeUnit;
        const { numerator, denominator } = reduced(
            elapsed.numerator * amount.numerator,
            elapsed.denominator * amount.denominator
        );
        const value = denominator === 1n ? `${numerator}` : `(${numerator} / ${denominator})`;
        return [`assert constraint { DurationOf(${slice}) == ${value} [${symbol}] }`];
    }

    // the attributes whose value differs from the one after the step before, all of them after the initialization
    private assignedValues(sourceStep: number): Line[] {
        const last = this.sourceSteps.lastIndexOf(sourceStep);
        const before = this.sourceSteps.lastIndexOf(sourceStep - 1);
        return [...preorder(this.subject)].flatMap((part) => {
            return part.attributes.flatMap(({ path, element }) => {
                const value = this.valueOf(roles.attributeValue, path, last) ?? undefined;
                if (
                    value === undefined ||
                    (before >= 0 && value === this.valueOf(roles.attributeValue, path, before))
                ) {
                    return [];
                }
                return [
                    `assert constraint { ${this.partPath(part)}${element.declaredName} == ${value} }`,
                ];
            });
        });
    }

    private render(firings: Firing[]): string {
        const system = typeOf(this.subject.element);
        const systemName = system?.$meta.qualifiedName ?? "";
        const runNames = new Names(featureNames(system));
        this.nameParts(this.subject, runNames);
        const none: Fraction = { numerator: 0n, denominator: 1n };
        const slices: { name: string; elapsed: Fraction; members: Line[] }[] = [];
        const dwells = new Map<number, string>();
        const after = (values: Line[]): Line[] => {
            return values.length > 0
                ? [{ text: `snapshot :>> done : ${systemName}`, members: values }]
                : [];
        };
        for (let sourceStep = 0; sourceStep <= this.sourceSteps.at(-1)!; sourceStep++) {
            const values = this.assignedValues(sourceStep);
            const events = firings
                .filter((firing) => {
                    return this.sourceSteps[firing.step] === sourceStep;
                })
                .map((firing) => {
                    return `event ${this.firingPath(firing)} [1];`;
                });
            if (sourceStep === 0) {
                const starts = [...preorder(this.subject)].flatMap((part) => {
                    return performances(part).flatMap((span) => {
                        return span.start === 0
                            ? [`event ${this.partPath(part)}${span.name}.start [1];`]
                            : [];
                    });
                });
                slices.push({
                    name: runNames.fresh("init"),
                    elapsed: none,
                    members: [...starts, ...events, ...after(values)],
                });
                continue;
            }
            const elapsed = this.elapsed(sourceStep);
            if (elapsed.numerator > 0n) {
                const name = runNames.fresh(`dwell${sourceStep}`);
                dwells.set(sourceStep, name);
                slices.push({ name, elapsed, members: [] });
            }
            if (events.length > 0 || values.length > 0) {
                slices.push({
                    name: runNames.fresh(`step${sourceStep}`),
                    elapsed: none,
                    members: [...events, ...after(values)],
                });
            }
        }
        const timeline = slices.flatMap(({ name, elapsed, members }, index): Line[] => {
            const slice = {
                text: `timeslice ${name} [1]`,
                members: [...this.duration(name, elapsed), ...members],
            };
            return index === 0
                ? [slice]
                : [
                      `succession : HappensJustBefore [1] first ${slices[index - 1].name} then ${name};`,
                      slice,
                  ];
        });
        const structure = this.renderPart(this.subject, dwells);
        const run: TextNode = {
            text: `part def Run :> ${systemName}`,
            members: [
                `bind ${slices[0].name}.startShot = self.startShot;`,
                "",
                ...timeline,
                ...structure.flatMap((node) => {
                    return ["", node];
                }),
            ],
        };
        const caseName = this.verificationCase.declaredName!;
        const witness: TextNode = {
            text: `verification witness : ${this.verificationCase.$meta.qualifiedName}`,
            members: [
                `subject :>> ${this.subject.element.declaredName ?? "subject"} : Run;`,
                `return :>> verdict = VerdictKind::${this.input.verdict};`,
            ],
        };
        const imports = new Set([
            "Occurrences::HappensJustBefore",
            ...(this.timeUnit ? ["Time::DurationOf", `SI::${this.timeUnit.symbol}`] : []),
            "VerificationCases::VerdictKind",
            ...[...this.imports].sort(),
        ]);
        const lines: string[] = [];
        printLines(
            [
                {
                    text: `package ${caseName}Trace`,
                    members: [
                        ...[...imports].map((name) => {
                            return `private import ${name};`;
                        }),
                        "",
                        witness,
                        "",
                        run,
                    ],
                },
            ],
            "",
            lines
        );
        return lines.join("\n") + "\n";
    }

    private nameParts(part: PartInstance, names: Names): void {
        for (const child of part.children) {
            const declared = child.element.declaredName ?? "part";
            child.name =
                child.index === undefined
                    ? declared
                    : names.fresh(`${lowerFirst(declared)}${child.index}`);
            this.nameParts(child, new Names(featureNames(typeOf(child.element))));
        }
    }

    // the path of a part in Run, with a trailing dot unless the part is the subject
    private partPath(part: PartInstance): string {
        const names: string[] = [];
        let current: PartInstance | undefined = part;
        while (current && current !== this.subject) {
            names.unshift(`${current.name}.`);
            const child: PartInstance = current;
            current = [...preorder(this.subject)].find((candidate) => {
                return candidate.children.includes(child);
            });
        }
        return names.join("");
    }

    private spanPath(span: Span): string {
        const names: string[] = [];
        let current: Span | undefined = span;
        while (current) {
            names.unshift(current.name);
            const child: Span = current;
            current = [...this.states.values()]
                .flatMap((state) => state.spans)
                .find((candidate) => candidate.occurrences.includes(child));
        }
        return `${this.partPath(span.state.part)}${names.join(".")}`;
    }

    private firingPath(firing: Firing): string {
        return `${this.spanPath(firing.owner)}.${firing.name}`;
    }

    // an occurrence named from inside `from`: relative when it lies inside it, from Run otherwise
    private occurrenceReference(span: Span, from: Span): string {
        const target = this.spanPath(span);
        const prefix = `${this.spanPath(from)}.`;
        return target.startsWith(prefix) ? target.slice(prefix.length) : target;
    }

    private hasOccurrences(part: PartInstance): boolean {
        return (
            performances(part).length > 0 ||
            part.children.some((child) => {
                return this.hasOccurrences(child);
            })
        );
    }

    private renderPart(part: PartInstance, dwells: Map<number, string>): Line[] {
        const lines: Line[] = [];
        for (const span of performances(part)) {
            const keyword =
                span.state.element.$type === "ExhibitStateUsage" ? "exhibit state" : "state";
            lines.push({
                text: `${keyword} ${span.name} :>> ${span.name} [1]`,
                members: this.spanMembers(span, dwells),
            });
        }
        for (const child of part.children) {
            if (!this.hasOccurrences(child)) {
                continue;
            }
            const declared = child.element.declaredName ?? "part";
            const header =
                child.index === undefined
                    ? `part ${child.name} :>> ${child.name}`
                    : `part ${child.name} [1] :> ${declared}`;
            lines.push({ text: header, members: this.renderPart(child, dwells) });
        }
        return lines;
    }

    private spanMembers(span: Span, dwells: Map<number, string>): Line[] {
        const lines: Line[] = [...this.stateActions(span)];
        const ordered: { step: number; rank: number; line: () => Line }[] = [];
        for (const occurrence of span.occurrences) {
            const declared = occurrence.state.element.declaredName ?? "state";
            const header = span.state.parallel
                ? `state ${occurrence.name} :>> ${declared} [1]`
                : `state ${occurrence.name} [1] :> ${declared}`;
            ordered.push({
                step: occurrence.start,
                rank: 1,
                line: () => {
                    return { text: header, members: this.spanMembers(occurrence, dwells) };
                },
            });
        }
        for (const firing of span.firings) {
            ordered.push({
                step: firing.step,
                rank: 0,
                line: () => {
                    return this.renderFiring(firing);
                },
            });
        }
        ordered.sort((left, right) => {
            return left.step - right.step || left.rank - right.rank;
        });
        lines.push(
            ...ordered.map((item) => {
                return item.line();
            })
        );
        // the wait of a step passes in the state the step leaves
        if (span.state.children.length === 0) {
            const start = this.sourceSteps[span.start];
            const end = span.end === undefined ? undefined : this.sourceSteps[span.end];
            const covered = [...dwells.entries()].filter(([step]) => {
                return step > start && (end === undefined || step <= end);
            });
            if (covered.length > 0) {
                lines.push(`event occurrence firstDwell [1] ::> ${covered[0][1]};`);
                lines.push(`event occurrence lastDwell [1] ::> ${covered.at(-1)![1]};`);
            }
        }
        return lines;
    }

    private renderFiring(firing: Firing): TextNode {
        const transition = firing.transition;
        const header =
            transition.declaredName !== undefined
                ? `transition ${firing.name} [1] :> ${transition.declaredName}`
                : `transition ${firing.name} [1]`;
        const members: Line[] = [`first ${this.occurrenceReference(firing.source, firing.owner)}`];
        if (transition.accepter) {
            members.push(this.copied(transition.accepter));
        }
        // the firing of a named transition subsets it and so has its guard, which a copy would redefine and SysIDE refuses
        if (transition.guard && transition.declaredName === undefined) {
            members.push(this.copied(transition.guard));
        }
        if (firing.sends.length > 0) {
            members.push({ text: "do action", members: this.renderSends(firing.sends, 1) });
        }
        members.push(
            `then ${firing.target ? this.occurrenceReference(firing.target, firing.owner) : "done"};`
        );
        return { text: header, members, open: true };
    }

    private stateActions(span: Span): Line[] {
        const lines: Line[] = [];
        for (const [keyword, sends] of [
            ["entry", span.entrySends],
            ["exit", span.exitSends],
        ] as const) {
            if (sends.length === 0) {
                continue;
            }
            if (sends.length === 1 && sends[0].actions.length === 0) {
                lines.push(
                    `${keyword} action send${this.itemName(sends[0].send)}1 ${this.sendText(sends[0].send)};`
                );
            } else {
                lines.push({ text: `${keyword} action`, members: this.renderSends(sends, 1) });
            }
        }
        return lines;
    }

    // the sends nested as the composite actions that ran them, below the entry, exit or effect action
    private renderSends(sends: SendRun[], depth: number): Line[] {
        const names = new Names();
        const order: (SendRun | ActionUsage)[] = [];
        const groups = new Map<ActionUsage, SendRun[]>();
        for (const run of sends) {
            const action = run.actions[depth];
            if (action === undefined) {
                order.push(run);
                continue;
            }
            if (!groups.has(action)) {
                groups.set(action, []);
                order.push(action);
            }
            groups.get(action)!.push(run);
        }
        return order.map((item) => {
            if ("send" in item) {
                return `action ${names.indexed(`send${this.itemName(item.send)}`)} [1] ${this.sendText(item.send)};`;
            }
            const name = names.indexed(lowerFirst(item.declaredName ?? "action"));
            return {
                text: `action ${name} [1]`,
                members: this.renderSends(groups.get(item)!, depth + 1),
            };
        });
    }

    // a package's member is visible in the model through the model's imports, which the trace does not have
    private imported(element: Element | undefined, name: string | undefined): void {
        if (
            element &&
            name &&
            isOwningMembership(element.$container) &&
            isPackage(element.$container.$container)
        ) {
            this.imports.add(`${element.$container.$container.$meta.qualifiedName}::${name}`);
        }
    }

    private copied(node: AstNode): string {
        for (const reference of AstUtils.streamAst(node).filter(isElementReference)) {
            this.imported(reference.parts[0]?.ref, reference.parts[0]?.$refText);
        }
        return text(node);
    }

    private item(send: SendActionUsage): Element | undefined {
        const value = (send.payload?.target as { value?: { target?: Element } } | undefined)?.value
            ?.target;
        return value ? typeOf(value) : undefined;
    }

    private itemName(send: SendActionUsage): string {
        return this.item(send)?.declaredName ?? "Item";
    }

    private sendText(send: SendActionUsage): string {
        this.imported(this.item(send), this.itemName(send));
        return `send new ${this.itemName(send)}() via ${text(send.sender)}`;
    }
}

function hasRole(
    { annotations }: { annotations: { annotation: string }[] },
    role: string
): boolean {
    return annotations.some(({ annotation }) => {
        return annotation === role;
    });
}

// the first occurrence of each state the part performs
function performances(part: PartInstance): Span[] {
    return part.states.flatMap((state) => {
        return state.spans.slice(0, 1);
    });
}

function flatten(entries: SemantifyrReportCall[], location: string): Located[] {
    return entries.flatMap((entry, index) => {
        const here = `${location}[${index}]`;
        return [{ entry, location: here }, ...flatten(entry.calls, `${here}.calls`)];
    });
}

function* preorder(part: PartInstance): Generator<PartInstance> {
    yield part;
    for (const child of part.children) {
        yield* preorder(child);
    }
}

function printLines(lines: Line[], indent: string, output: string[]): void {
    for (const line of lines) {
        if (typeof line === "string") {
            output.push(line === "" ? "" : `${indent}${line}`);
            continue;
        }
        if (line.open) {
            output.push(`${indent}${line.text}`);
            printLines(line.members, `${indent}    `, output);
            continue;
        }
        if (line.members.length === 0) {
            output.push(`${indent}${line.text};`);
            continue;
        }
        output.push(`${indent}${line.text} {`);
        printLines(line.members, `${indent}    `, output);
        output.push(`${indent}}`);
    }
}
