import type { SemantifyrNameMap } from "./SemantifyrNameMap.js";

export type SemantifyrReportValue =
    | boolean
    | number
    | string
    | null
    | SemantifyrReportValue[]
    | { [field: string]: SemantifyrReportValue };

export interface SemantifyrReportCall {
    self: string;
    transition: string;
    arguments: Record<string, SemantifyrReportValue>;
    calls: SemantifyrReportCall[];
}

interface SemantifyrReportInitialEntry {
    state: number;
    calls: SemantifyrReportCall[];
}

interface SemantifyrReportAnnotation {
    annotation: string;
}

interface SemantifyrObservedTransition {
    transition: string;
    annotations: SemantifyrReportAnnotation[];
}

interface SemantifyrObservedProperty {
    property: string;
    annotations: SemantifyrReportAnnotation[];
}

export interface SemantifyrReportObservation {
    self: string;
    property: string;
}

export interface SemantifyrReportPropertyValue extends SemantifyrReportObservation {
    value: SemantifyrReportValue;
}

interface SemantifyrReportState {
    properties: SemantifyrReportPropertyValue[];
}

interface SemantifyrReportStep {
    source: number;
    target: number;
    elapsed: number | string;
    calls: SemantifyrReportCall[];
}

export interface SemantifyrReportTrace {
    transitions: SemantifyrObservedTransition[];
    properties: SemantifyrObservedProperty[];
    constants: SemantifyrReportPropertyValue[];
    absent: SemantifyrReportObservation[];
    initial: SemantifyrReportInitialEntry;
    states: SemantifyrReportState[];
    steps: SemantifyrReportStep[];
}

interface SemantifyrReportResult {
    verdict: string;
}

export interface SemantifyrReport {
    verificationCase: string;
    result: SemantifyrReportResult;
    trace?: SemantifyrReportTrace | null;
}

export interface SemantifyrTraceParameters {
    report: unknown;
    nameMap: unknown;
}

export interface SemantifyrElementsParameters {
    nameMap: unknown;
    names: unknown;
}

export interface SemantifyrTraceInput {
    verificationCase: string;
    verdict: "pass" | "fail";
    trace: SemantifyrReportTrace;
    nameMap: SemantifyrNameMap;
}

export class SemantifyrTraceError extends Error {
    constructor(
        readonly location: string,
        message: string
    ) {
        super(`${location}: ${message}`);
    }
}

type Check = (value: unknown, location: string) => void;

function fail(location: string, expected: string): never {
    throw new SemantifyrTraceError(location, `expected ${expected}`);
}

const string: Check = (value, location) => {
    if (typeof value !== "string") {
        fail(location, "a string");
    }
};

const index: Check = (value, location) => {
    if (!Number.isInteger(value) || (value as number) < 0) {
        fail(location, "an index");
    }
};

const fraction: Check = (value, location) => {
    const whole = Number.isInteger(value) && (value as number) >= 0;
    if (!whole && !(typeof value === "string" && /^\d+(\/[1-9]\d*)?$/.test(value))) {
        fail(location, "a fraction");
    }
};

function nullable(check: Check): Check {
    return (value, location) => {
        if (value !== null) {
            check(value, location);
        }
    };
}

function object(fields: Record<string, Check>, optional: readonly string[] = []): Check {
    return (value, location) => {
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
            fail(location, "an object");
        }
        for (const [field, check] of Object.entries(fields)) {
            const member = (value as Record<string, unknown>)[field];
            if (member === undefined && optional.includes(field)) {
                continue;
            }
            check(member, `${location}.${field}`);
        }
    };
}

function record(value: Check): Check {
    return (candidate, location) => {
        object({})(candidate, location);
        for (const [key, member] of Object.entries(candidate as Record<string, unknown>)) {
            value(member, `${location}["${key}"]`);
        }
    };
}

function array(element: Check): Check {
    return (value, location) => {
        if (!Array.isArray(value)) {
            fail(location, "an array");
        }
        value.forEach((item, position) => {
            element(item, `${location}[${position}]`);
        });
    };
}

const call: Check = (value, location) => {
    object({
        self: string,
        transition: string,
        arguments: object({}),
        calls: array(call),
    })(value, location);
};

const annotations = array(object({ annotation: string }));

const observation = { self: string, property: string };

// a value of null is the library's `nothing`
const present: Check = (value, location) => {
    if (value === undefined) {
        fail(location, "a value");
    }
};

const propertyValues = array(object({ ...observation, value: present }));

const checks: Record<"report" | "nameMap" | "names", Check> = {
    report: object(
        {
            verificationCase: string,
            result: object({ verdict: string }),
            trace: nullable(
                object({
                    transitions: array(object({ transition: string, annotations })),
                    properties: array(object({ property: string, annotations })),
                    constants: propertyValues,
                    absent: array(object(observation)),
                    initial: object({ state: index, calls: array(call) }),
                    states: array(object({ properties: propertyValues })),
                    steps: array(
                        object({
                            source: index,
                            target: index,
                            elapsed: fraction,
                            calls: array(call),
                        })
                    ),
                })
            ),
        },
        ["trace"]
    ),
    nameMap: object(
        {
            modelHash: string,
            package: string,
            entries: array(
                object({ sysml: string, oxsts: string, type: string, document: string }, [
                    "type",
                    "document",
                ])
            ),
            documents: record(string),
        },
        ["documents"]
    ),
    names: array(string),
};

const verdicts: Record<string, "pass" | "fail"> = {
    Passed: "pass",
    Failed: "fail",
};

function checkStates(trace: SemantifyrReportTrace): void {
    const location = "report.json.trace";
    const state = (value: number, at: string): void => {
        if (value >= trace.states.length) {
            throw new SemantifyrTraceError(
                at,
                `state ${value}, where the trace has ${trace.states.length}`
            );
        }
    };
    state(trace.initial.state, `${location}.initial.state`);
    let previous = trace.initial.state;
    trace.steps.forEach((step, position) => {
        state(step.source, `${location}.steps[${position}].source`);
        state(step.target, `${location}.steps[${position}].target`);
        if (step.source !== previous) {
            throw new SemantifyrTraceError(
                `${location}.steps[${position}].source`,
                `state ${step.source}, where the step before it ended in state ${previous}`
            );
        }
        previous = step.target;
    });
}

export function readNameMap(nameMap: unknown): SemantifyrNameMap {
    checks.nameMap(nameMap, "names.json");
    return nameMap as SemantifyrNameMap;
}

export function readNames(names: unknown): string[] {
    checks.names(names, "names");
    return names as string[];
}

export function readTraceInput(parameters: SemantifyrTraceParameters): SemantifyrTraceInput {
    checks.report(parameters.report, "report.json");
    const nameMap = readNameMap(parameters.nameMap);
    const report = parameters.report as SemantifyrReport;
    const verdict = verdicts[report.result.verdict];
    if (verdict === undefined) {
        throw new SemantifyrTraceError(
            "report.json.result.verdict",
            `${report.result.verdict}, where a trace is shown for Passed or Failed`
        );
    }
    const trace = report.trace;
    if (!trace) {
        throw new SemantifyrTraceError("report.json.trace", "the report holds no trace");
    }
    checkStates(trace);
    return {
        verificationCase: report.verificationCase,
        verdict,
        trace,
        nameMap,
    };
}
