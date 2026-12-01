import { AstUtils } from "langium";
import { ast, type ConnectorMeta, type ElementMeta } from "syside-languageserver";

interface MetamodelClass {
    attributes: string[];
    parents: string[];
}

interface RefineryAttribute {
    definingClass: string;
    name: string;
}

export interface MappingConfiguration {
    metamodel: Map<string, MetamodelClass>;
    whitelist: Set<string>;
    refineryAttributes: RefineryAttribute[];
}

export interface MappedModel {
    text: string;
    nodes: Map<string, ElementMeta>;
}

export function readMetamodel(text: string): Map<string, MetamodelClass> {
    const classes = new Map<string, MetamodelClass>();
    let current: MetamodelClass | undefined;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        const declaration = /^class\s+(\w+)(?:\s+extends\s+([\w,\s]+))?/.exec(line);
        if (declaration) {
            current = {
                attributes: [],
                parents: (declaration[2] ?? "")
                    .split(",")
                    .map((parent) => {
                        return parent.trim();
                    })
                    .filter((parent) => {
                        return parent.length > 0;
                    }),
            };
            classes.set(declaration[1], current);
            continue;
        }
        const attribute = /^\w+\[.*?\]\s+(\w+)/.exec(line);
        if (current && attribute) current.attributes.push(attribute[1]);
    }
    return classes;
}

function contentLines(text: string): string[] {
    return text
        .split(/\r?\n/)
        .map((line) => {
            return line.trim();
        })
        .filter((line) => {
            return line.length > 0 && !line.startsWith("#");
        });
}

export function readWhitelist(text: string): Set<string> {
    return new Set(contentLines(text));
}

export function readRefineryAttributes(text: string): RefineryAttribute[] {
    return contentLines(text).map((line) => {
        const match = /^(\w+)::(\w+)(?:\s+\w+)?$/.exec(line);
        if (!match) {
            throw new Error(
                `Invalid refinery attribute definition: ${line}. Expected format: ClassName::attributeName [type]`
            );
        }
        return {
            definingClass: match[1],
            name: match[2],
        };
    });
}

function definingClassOf(
    metamodel: Map<string, MetamodelClass>,
    className: string,
    attribute: string
): string | undefined {
    const definition = metamodel.get(className);
    if (!definition) return undefined;
    if (definition.attributes.includes(attribute)) return className;
    for (const parent of definition.parents) {
        const found = definingClassOf(metamodel, parent, attribute);
        if (found) return found;
    }
    return undefined;
}

function isKindOf(
    metamodel: Map<string, MetamodelClass>,
    className: string,
    general: string
): boolean {
    return (
        className === general ||
        (metamodel.get(className)?.parents ?? []).some((parent) => {
            return isKindOf(metamodel, parent, general);
        })
    );
}

const renamedMetaclasses: Record<string, string | undefined> = {
    ItemFeature: "PayloadFeature",
    ItemFlow: "Flow",
    ItemFlowEnd: "FlowEnd",
    SuccessionItemFlow: "SuccessionFlow",
    SysMLFunction: "Function",
};

function isTransitionSuccession(element: ElementMeta): boolean {
    const membership = element.parent();
    const transition = membership?.parent();
    return Boolean(
        transition?.is(ast.TransitionUsage.$type) &&
        (transition.then === membership || transition.else === membership)
    );
}

export function metaclassOf(element: ElementMeta): string {
    if (element.is(ast.LiteralNumber.$type)) {
        return element.isInteger ? "LiteralInteger" : "LiteralRational";
    }
    // sysml-2ls parses the empty ends of successions as features and transition successions as successions as usages
    if (
        element.nodeType() === ast.Feature.$type &&
        element.parent()?.parent()?.is(ast.SuccessionAsUsage.$type)
    ) {
        return ast.ReferenceUsage.$type;
    }
    if (element.is(ast.SuccessionAsUsage.$type) && isTransitionSuccession(element)) {
        return ast.Succession.$type;
    }
    return renamedMetaclasses[element.nodeType()] ?? element.nodeType();
}

function isOwnedRelatedElement(element: ElementMeta): boolean {
    const parent = element.parent();
    return Boolean(
        parent?.is(ast.Relationship.$type) &&
        (!element.is(ast.Relationship.$type) ||
            element === parent.element() ||
            element === parent.source())
    );
}

function ownerOf(element: ElementMeta): ElementMeta | undefined {
    const parent = element.parent();
    if (!parent || !isOwnedRelatedElement(element)) return parent;
    return isOwnedRelatedElement(parent) ? undefined : parent.parent();
}

function relatedFeaturesOf(connector: ConnectorMeta): (ElementMeta | undefined)[] {
    return connector.allEnds().map((end) => {
        return end.specializations(ast.ReferenceSubsetting.$type).at(0)?.element();
    });
}

function present(elements: (ElementMeta | undefined)[]): ElementMeta[] {
    return elements.filter((element): element is ElementMeta => {
        return element !== undefined;
    });
}

function sourcesOf(relationship: ElementMeta): ElementMeta[] {
    if (relationship.is(ast.Connector.$type)) {
        return present(relatedFeaturesOf(relationship).slice(0, 1));
    }
    if (relationship.is(ast.Dependency.$type)) return relationship.client;
    if (relationship.is(ast.Association.$type) || !relationship.is(ast.Relationship.$type)) {
        return [];
    }
    return present([relationship.source()]);
}

function targetsOf(relationship: ElementMeta): ElementMeta[] {
    if (relationship.is(ast.Connector.$type)) {
        return present(relatedFeaturesOf(relationship).slice(1));
    }
    if (relationship.is(ast.Dependency.$type)) return relationship.supplier;
    if (relationship.is(ast.Association.$type) || !relationship.is(ast.Relationship.$type)) {
        return [];
    }
    return present([relationship.element()]);
}

// the relations the reused patterns read; the metamodel defines many more
const relations: Record<string, (element: ElementMeta) => ElementMeta[]> = {
    "Element::owner": (element) => {
        return present([ownerOf(element)]);
    },
    "Relationship::source": sourcesOf,
    "Relationship::target": targetsOf,
    "Subsetting::subsettingFeature": sourcesOf,
    "Subsetting::subsettedFeature": targetsOf,
    "FeatureChaining::chainingFeature": targetsOf,
};

const attributes: Record<string, (element: ElementMeta) => string | undefined> = {
    "LiteralExpression::value": (element) => {
        if (
            element.isAny(
                ast.LiteralBoolean.$type,
                ast.LiteralNumber.$type,
                ast.LiteralString.$type
            )
        ) {
            return String(element.literal);
        }
        return undefined;
    },
};

function quoted(name: string): string {
    return `'${name}'`;
}

// the syntax tree holds every element written in the files and none that sysml-2ls implies
export function mapModel(roots: ast.Namespace[], configuration: MappingConfiguration): MappedModel {
    const { metamodel, whitelist, refineryAttributes } = configuration;
    const owned = new Set<ElementMeta>();
    for (const root of roots) {
        for (const node of AstUtils.streamAst(root)) {
            if (node.$meta?.is(ast.Element.$type)) owned.add(node.$meta);
        }
    }

    const names = new Map<ElementMeta, string>();
    const nodes = new Map<string, ElementMeta>();
    const nameOf = (element: ElementMeta): string => {
        let name = names.get(element);
        if (name === undefined) {
            name = `e${names.size + 1}`;
            names.set(element, name);
            nodes.set(name, element);
        }
        return name;
    };

    const classLines = ["% Model from sysml-2ls", "", "% Class instances:", ""];
    const connectionLines: string[] = [];
    const attributeLines: string[] = [];
    const typed = new Set<ElementMeta>();
    const assertClass = (element: ElementMeta, metaclass: string): boolean => {
        if (typed.has(element) || !whitelist.has(metaclass)) return false;
        typed.add(element);
        if (element.declaredName) classLines.push(`% ${element.declaredName}`);
        classLines.push(`${metaclass}(${quoted(nameOf(element))}).`);
        return true;
    };

    for (const element of owned) {
        const metaclass = metaclassOf(element);
        if (!assertClass(element, metaclass)) continue;
        const node = quoted(nameOf(element));
        for (const attribute of refineryAttributes) {
            const qualifiedName = `${attribute.definingClass}::${attribute.name}`;
            const read = attributes[qualifiedName];
            if (!read) throw new Error(`The mapping cannot produce the attribute ${qualifiedName}`);
            const value = read(element);
            if (value !== undefined && isKindOf(metamodel, metaclass, attribute.definingClass)) {
                attributeLines.push(`${qualifiedName}(${node}): ${JSON.stringify(value)}.`);
            }
        }
        for (const [qualifiedName, read] of Object.entries(relations)) {
            const [definingClass, attribute] = qualifiedName.split("::");
            if (definingClassOf(metamodel, metaclass, attribute) !== definingClass) continue;
            for (const target of read(element)) {
                connectionLines.push(`${qualifiedName}(${node}, ${quoted(nameOf(target))}).`);
            }
        }
    }
    for (const element of Array.from(names.keys())) {
        if (!owned.has(element)) assertClass(element, metaclassOf(element));
    }

    const text = [
        ...classLines,
        "",
        "% Connections",
        "",
        ...connectionLines,
        "",
        "% Attributes",
        "",
        ...attributeLines,
    ].join("\n");
    return {
        text,
        nodes,
    };
}
