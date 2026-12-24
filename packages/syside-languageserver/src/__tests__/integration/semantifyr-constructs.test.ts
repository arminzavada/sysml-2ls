import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { URI } from "vscode-uri";
import type { SysMLSharedServices } from "../../services/services.js";
import type { SysMLBuildOptions } from "../../services/shared/workspace/document-builder.js";
import { mapSysMLNamespaceToSemantifyr } from "../../services/lsp/semantifyr/SemantifyrMapper.js";
import { DiagnosticSeverity, type Diagnostic } from "vscode-languageserver";
import {
    SemantifyrConstructs,
    type SemantifyrConstructId,
    type SemantifyrErrorId,
} from "../../services/lsp/semantifyr/SemantifyrConstructs.js";
import type { Namespace } from "#generated/ast.js";
import { setupServicesWithStdlib } from "./stdlib-fixture.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

const header = `
private import ScalarValues::Integer;
private import ScalarValues::Boolean;
private import SI::*;

item def Signal;
port def Feed {
    in item signal : Signal;
}
`;

// a part with a port, an attribute and a state, its body and its state's body filled in
const machine = (body: string, behaviour = ""): string => `
${header}
part def Machine {
    port input : Feed;
    attribute count : Integer := 0;
    ${body}
    exhibit state Behaviour {
        entry; then Idle;
        state Idle;
        ${behaviour}
    }
}
`;

// a state Waiting with the given body, entered from Idle, beside a state Busy
const waiting = (body: string): string => {
    return machine("", `state Waiting { ${body} } state Busy; transition first Idle then Waiting;`);
};

// two machines, each with two ports, and the given members beside them
const plant = (body: string, definitions = ""): string => `
${machine("port output : ~Feed;")}
${definitions}
part def Plant {
    part a : Machine;
    part b : Machine;
    ${body}
}
`;

const checked = (constraint: string, model = machine("")): string => `
${model}
verification def Check {
    subject machine : Machine;
    objective {
        verify requirement {
            require constraint { ${constraint} }
        }
    }
}
`;

interface ConstructCase {
    construct: SemantifyrConstructId;
    model: string;
    // the text a diagnostic is located on, for a construct that draws a warning or is refused
    located?: string;
    // a line the OXSTS holds, for a construct that translates
    emits?: string;
}

interface ErrorCase {
    error: SemantifyrErrorId;
    model: string;
    located: string;
}

const errorCases: ErrorCase[] = [
    {
        error: "assignmentToBound",
        model: machine(
            "attribute limit : Integer = 3;",
            "transition first Idle do assign limit := 4 then Idle;"
        ),
        located: "assign limit := 4",
    },
    {
        error: "initialGuardClosed",
        model: `${header}\npart def Machine { exhibit state Behaviour { transition first start if false then Idle; state Idle; } }`,
        located: "false",
    },
    {
        error: "initialGuardClosed",
        model: `${header}\npart def Machine { exhibit state Behaviour { entry; then Idle; if false then Idle; state Idle; } }`,
        located: "false",
    },
    {
        error: "initialGuardClosed",
        model: `${header}\npart def Machine { exhibit state Behaviour { entry action init; transition first init if false then Idle; state Idle; } }`,
        located: "false",
    },
    {
        error: "transitionWithoutSource",
        model: waiting("accept Signal via input then Busy;"),
        located: "accept Signal via input then Busy;",
    },
    {
        error: "translationFailure",
        model: plant("interface link : Machine connect a.output to b.input;"),
        located: "interface link : Machine connect a.output to b.input;",
    },
];

const cases: ConstructCase[] = [
    {
        construct: "package",
        model: `package Wrapped {\n${checked("mustAlways(machine.count >= 0)")}\n}`,
        emits: "class Machine : Part",
    },
    {
        construct: "unreached",
        model: `${machine("")}\npackage Elsewhere { part def Unchecked { action def Work; } use case def CrossStreet; }`,
        emits: "class Machine : Part",
    },
    {
        construct: "unreached",
        model: plant("", "interface def Unused { attribute rate : Integer; }"),
        emits: "class Plant : Part",
    },
    {
        construct: "import",
        model: machine(""),
        emits: "class Machine : Part",
    },
    {
        construct: "alias",
        model: `${machine("")}\nalias Other for Feed;\npart def Plant { port feed : Other; }`,
        emits: "contains feed: Feed subsets ports",
    },
    {
        construct: "annotation",
        model: machine("doc /* a machine */"),
        emits: "class Machine : Part",
    },
    {
        construct: "builtinCalculation",
        model: `${machine("")}\ncalc def eventually { in x : Boolean; return : Boolean; }`,
        emits: "class Machine : Part",
    },
    {
        construct: "calculation",
        model: `${machine("", "transition first Idle if twice(count) > 0 then Idle;")}\ncalc def twice { in x : Integer; return : Integer; }`,
        located: "calc def twice { in x : Integer; return : Integer; }",
    },
    {
        construct: "topLevelUsage",
        model: `${machine("")}\npart machine : Machine;\npart def Plant { part copy :> machine; }`,
        located: "part machine : Machine;",
    },
    {
        construct: "topLevelDefinition",
        model: `${machine("", "state Busy { entry action work : Work; }")}\naction def Work;`,
        located: "action def Work;",
    },
    {
        construct: "enumerationDefinition",
        model: `${machine("attribute colour : Colour;")}\nenum def Colour { enum red; enum green; }`,
        located: "enum def Colour { enum red; enum green; }",
    },
    {
        construct: "partDefinition",
        model: machine(""),
        emits: "class Machine : Part",
    },
    {
        construct: "partSpecialization",
        model: `
${machine("")}
part def Special :> Machine;
`,
        emits: "class Special : Machine",
    },
    {
        construct: "partSpecializationSeveral",
        model: `
${machine("")}
part def Plant;
part def Special :> Machine, Plant;
`,
        located: "Plant",
    },
    {
        construct: "definitionSpecialization",
        model: `
${machine("")}
port def Special :> Feed;
`,
        located: "Feed",
    },
    {
        construct: "partUsage",
        model: `${machine("")}\npart def Plant { part machine : Machine; }`,
        emits: "contains machine: Machine subsets parts",
    },
    {
        construct: "partUsagePortion",
        model: `${machine("")}\npart def Plant { individual part machine : Machine; }`,
        located: "individual part machine : Machine;",
    },
    {
        construct: "partUsagePortion",
        model: `${machine("")}\npart def Plant { snapshot part machine : Machine; }`,
        located: "snapshot part machine : Machine;",
    },
    {
        construct: "partUsagePortion",
        model: `${machine("")}\npart def Plant { timeslice part machine : Machine; }`,
        located: "timeslice part machine : Machine;",
    },
    {
        construct: "partCreationDestruction",
        model: machine("", "transition first Idle do send new Machine() via input then Idle;"),
        located: "new Machine()",
    },
    {
        construct: "partCreationDestruction",
        model: machine("", "transition first Idle do assign count := new Machine() then Idle;"),
        located: "new Machine()",
    },
    {
        construct: "partCreationDestruction",
        model: machine("", "state Busy { entry action { terminate; } }"),
        located: "terminate;",
    },
    {
        construct: "partUsageUntyped",
        model: `${machine("")}\npart def Plant { part machine; }`,
        located: "part machine;",
    },
    {
        construct: "multipleTypings",
        model: `${machine("")}\npart def Other;\npart def Plant { part machine : Machine, Other; }`,
        located: "part machine : Machine, Other;",
    },
    {
        construct: "usageSpecialization",
        model: `${machine("")}\npart def Plant { part machine : Machine; part other :> machine; }`,
        located: "part other :> machine;",
    },
    {
        construct: "usageBody",
        model: `${machine("")}\npart def Plant { part machine : Machine { attribute extra : Integer; } }`,
        located: "attribute extra : Integer;",
    },
    {
        construct: "multiplicityZero",
        model: `${machine("")}\npart def Plant { part machine : Machine[0]; }`,
        emits: "class Plant : Part",
    },
    {
        construct: "multiplicityLiteral",
        model: `${machine("")}\npart def Plant { part machines : Machine[2]; }`,
        emits: "contains machines_2: Machine subsets machines",
    },
    {
        construct: "multiplicityAttribute",
        model: machine("attribute counts : Integer[3];"),
        located: "[3]",
    },
    {
        construct: "multiplicityOptional",
        model: `${machine("")}\npart def Plant { part machine : Machine[0..1]; }`,
        located: "[0..1]",
    },
    {
        construct: "multiplicityOther",
        model: `${machine("")}\npart def Plant { part machines : Machine[1..*]; }`,
        located: "[1..*]",
    },
    {
        construct: "multipleReference",
        model: `${machine("")}\npart def Plant { part machines : Machine[2]; port feed : ~Feed; bind feed = machines.input; }`,
        located: "bind feed = machines.input;",
    },
    {
        construct: "multipleReference",
        model: plant("interface a.output to c.input; part c : Machine[2];"),
        located: "c.input",
    },
    {
        construct: "partAction",
        model: machine("action work;"),
        located: "action work;",
    },
    {
        construct: "partMember",
        model: machine("assert constraint { count >= 0 }"),
        located: "assert constraint { count >= 0 }",
    },
    {
        construct: "connection",
        model: plant("connect a.output to b.input;"),
        located: "connect a.output to b.input;",
    },
    {
        construct: "partTraceLink",
        model: `${machine("satisfy positive by self; allocate input to count; dependency input to count;")}\nrequirement positive;`,
        emits: "class Machine : Part",
    },
    {
        construct: "portDefinition",
        model: machine(""),
        emits: "class ConjugatedFeed : ConjugatedPort",
    },
    {
        construct: "portItem",
        model: `${machine("")}\nport def Duplex { in item request : Signal; out item reply : Signal; }`,
        emits: "class Duplex : NormalPort",
    },
    {
        construct: "portItemType",
        model: machine(""),
        emits: "class Feed : NormalPort",
    },
    {
        construct: "portMember",
        model: `${machine("")}\nport def Other { attribute rate : Integer; }`,
        located: "attribute rate : Integer;",
    },
    {
        construct: "portUsage",
        model: machine(""),
        emits: "contains input: Feed subsets ports",
    },
    {
        construct: "portRedefinition",
        model: `
${machine("")}
part def Special :> Machine {
    port :>> input;
}
`,
        emits: "redefine contains input: Feed",
    },
    {
        construct: "portRedefinitionOther",
        model: `
${machine("")}
part def Special :> Machine {
    port :>> input : ~Feed;
}
`,
        located: "port :>> input : ~Feed;",
    },
    {
        construct: "portConjugation",
        model: machine("port output : ~Feed;"),
        emits: "contains output: ConjugatedFeed subsets ports",
    },
    {
        construct: "portUsageUntyped",
        model: machine("port loose;"),
        located: "port loose;",
    },
    {
        construct: "itemDefinition",
        model: machine(""),
        emits: "global containment global_Signal: Signal[1]",
    },
    {
        construct: "itemMember",
        model: `${machine("")}\nitem def Payload { attribute value : Integer; }`,
        located: "attribute value : Integer;",
    },
    {
        construct: "itemSpecialization",
        model: `${machine("")}\nitem def Special :> Signal;`,
        located: "Signal",
    },
    {
        construct: "interface",
        model: plant("interface a.output to b.input;"),
        emits: "contains interface1: Interface subsets interfaces",
    },
    {
        construct: "interfaceTyped",
        model: plant(
            "interface link : Link connect a.output to b.input;",
            "interface def Link { end port supplier : ~Feed; end port consumer : Feed; }"
        ),
        emits: "contains link: Interface subsets interfaces",
    },
    {
        construct: "interfaceDefinition",
        model: plant(
            "interface : Link connect a.output to b.input;",
            "interface def Link { doc /* two ports */ end supplier : ~Feed; end consumer : Feed; }"
        ),
        emits: "redefine refers target: Port = b.input",
    },
    {
        construct: "interfaceDefinitionOther",
        model: plant(
            "interface : Link connect a.output to b.input;",
            "interface def Link { end supplier : ~Feed; end consumer : Feed; attribute rate : Integer; }"
        ),
        located: "attribute rate : Integer;",
    },
    {
        construct: "interfaceDefinitionOther",
        model: plant(
            "interface : Link connect a.output to b.input;",
            "interface def Link { end supplier : ~Feed; }"
        ),
        located: "interface def Link { end supplier : ~Feed; }",
    },
    {
        construct: "interfaceDefinitionOther",
        model: plant(
            "interface : Link connect a.output to b.input;",
            "interface def Link { end [1] port supplier : ~Feed; end consumer : Feed; }"
        ),
        located: "end [1] port supplier : ~Feed;",
    },
    {
        construct: "definitionSpecialization",
        model: plant(
            "interface : Special connect a.output to b.input;",
            "interface def Link { end supplier : ~Feed; end consumer : Feed; } interface def Special :> Link;"
        ),
        located: "Link",
    },
    {
        construct: "topLevelDefinition",
        model: plant(
            "connection : Link connect a.output to b.input;",
            "connection def Link { end supplier; end consumer; }"
        ),
        located: "connection def Link { end supplier; end consumer; }",
    },
    {
        construct: "interfaceEnds",
        model: plant("part c : Machine; interface (a.output, b.input, c.input);"),
        located: "interface (a.output, b.input, c.input);",
    },
    {
        construct: "interfaceEnds",
        model: plant("interface link;"),
        located: "interface link;",
    },
    {
        construct: "interfaceEnd",
        model: plant("port feed : Feed; interface feed to b.input;"),
        located: "feed",
    },
    {
        construct: "interfaceEnd",
        model: plant("interface a.output to b;"),
        located: "b",
    },
    {
        construct: "interfaceEnd",
        model: `${plant("")}\npart def Site { part plant : Plant; part c : Machine; interface plant.a.output to c.input; }`,
        located: "plant.a.output",
    },
    {
        construct: "interfaceEnd",
        model: plant(
            "interface link : Link connect a.output to b.input; interface link.supplier to b.input;",
            "interface def Link { end supplier : ~Feed; end consumer : Feed; }"
        ),
        located: "link.supplier",
    },
    {
        construct: "interfaceMultiplicity",
        model: plant("interface link[2] connect a.output to b.input;"),
        located: "[2]",
    },
    {
        construct: "interfaceMultiplicity",
        model: plant("interface a.output to [0..1] b.input;"),
        located: "[0..1] b.input",
    },
    {
        construct: "usageBody",
        model: plant("interface a.output to b.input { attribute rate : Integer; }"),
        located: "attribute rate : Integer;",
    },
    {
        construct: "flow",
        model: plant("flow from a.output to b.input;"),
        located: "flow from a.output to b.input;",
    },
    {
        construct: "flow",
        model: plant("flow of Signal from a.output to b.input;"),
        located: "flow of Signal from a.output to b.input;",
    },
    {
        construct: "flow",
        model: plant("succession flow from a.output to b.input;"),
        located: "succession flow from a.output to b.input;",
    },
    {
        construct: "binding",
        model: `${machine("")}\npart def Plant { port feed : Feed; part machine : Machine; bind feed = machine.input; }`,
        emits: "refers feed: Feed subsets ports = machine.input",
    },
    {
        construct: "bindingInherited",
        model: `
${machine("")}
part def Plant {
    port feed : Feed;
    part machine : Machine;
}
part def Special :> Plant {
    bind feed = machine.input;
}
`,
        emits: "redefine refers feed: Feed = machine.input",
    },
    {
        construct: "bindingRebound",
        model: `
${machine("")}
part def Plant {
    port feed : Feed;
    part machine : Machine;
    bind feed = machine.input;
}
part def Special :> Plant {
    part other : Machine;
    bind feed = other.input;
}
`,
        located: "bind feed = other.input;",
    },
    {
        construct: "bindingOther",
        model: `${machine("")}\npart def Plant { port feed : Feed; part machine : Machine; bind machine.input = feed; }`,
        located: "bind machine.input = feed;",
    },
    {
        construct: "attribute",
        model: machine("attribute ready : Boolean := true;"),
        emits: "contains ready: BooleanAttribute subsets attributes",
    },
    {
        construct: "attributeRealOrEnumeration",
        model: machine("attribute ratio : ScalarValues::Real;"),
        located: "attribute ratio : ScalarValues::Real;",
    },
    {
        construct: "attributeType",
        model: machine("attribute label : ScalarValues::String;"),
        located: "attribute label : ScalarValues::String;",
    },
    {
        construct: "attributeBinding",
        model: machine("attribute doubled : Integer = count * 2;"),
        emits: "redefine contains value: MultiplicationOperatorExpression",
    },
    {
        construct: "attributeInitial",
        model: machine("attribute start : Integer default := -1;"),
        emits: "redefine contains value: UnaryMinusExpression",
    },
    {
        construct: "attributeDefault",
        model: machine("attribute limit : Integer default 3;"),
        emits: "redefine refers isDefault: bool = true",
    },
    {
        construct: "attributeUnvalued",
        model: machine("attribute free : Integer;"),
        emits: "contains free: IntegerAttribute subsets attributes",
    },
    {
        construct: "attributeOutsidePart",
        model: machine("", "state Busy { attribute local : Integer; }"),
        located: "attribute local : Integer;",
    },
    {
        construct: "exhibitState",
        model: machine(""),
        emits: "contains Behaviour: ExhibitedState subsets exhibitState",
    },
    {
        construct: "exhibitStateReferenced",
        model: `${header}\npart def Machine { state behaviour { entry; then Idle; state Idle; } exhibit behaviour; }`,
        emits: "contains behaviour: ExhibitedState subsets exhibitState",
    },
    {
        construct: "exhibitStateOther",
        model: `${header}\npart def Monitor { state supervising; }\npart def Machine :> Monitor { exhibit supervising; }`,
        located: "exhibit supervising;",
    },
    {
        construct: "usageBody",
        model: `${header}\npart def Machine { state behaviour; exhibit behaviour { state Idle; } }`,
        located: "exhibit behaviour { state Idle; }",
    },
    {
        construct: "exhibitStateTyped",
        model: `${header}\nstate def Cycle { entry; then Idle; state Idle; }\npart def Machine { exhibit state behaviour : Cycle; }`,
        emits: "contains behaviour: Cycle subsets exhibitState",
    },
    {
        construct: "partState",
        model: `${header}\npart def Machine { state behaviour { entry; then Idle; state Idle; } }`,
        emits: "contains behaviour: ExhibitedState subsets ownedStates",
    },
    {
        construct: "partStateSeveral",
        model: `${header}\npart def Machine { exhibit state One; state Other; }`,
        emits: "contains Other: ExhibitedState subsets ownedStates",
    },
    {
        construct: "partStateSeveral",
        model: `${header}\npart def Machine { exhibit state One; exhibit state Other; }`,
        emits: "contains Other: ExhibitedState subsets exhibitState",
    },
    {
        construct: "partStateSeveral",
        model: `${header}\npart def Machine { state One; state Other; }`,
        emits: "contains Other: ExhibitedState subsets ownedStates",
    },
    {
        construct: "stateDefinition",
        model: `${header}\nstate def Cycle { entry; then Idle; state Idle; }`,
        emits: "class Cycle : ExhibitedState",
    },
    {
        construct: "stateUsage",
        model: machine(""),
        emits: "contains Idle: State subsets states",
    },
    {
        construct: "stateUsageTyped",
        model: `${header}\nstate def Cycle;\npart def Machine { exhibit state Behaviour { entry; then Idle; state Idle : Cycle; } }`,
        located: "state Idle : Cycle;",
    },
    {
        construct: "parallelState",
        model: machine("", "state Both parallel { state Left; state Right; }"),
        emits: "contains Both: ParallelState subsets states",
    },
    {
        construct: "stateMember",
        model: machine("", "state Busy { action work; }"),
        located: "action work;",
    },
    {
        construct: "compositeWithoutInitial",
        model: machine("", "state Busy { state Inner; }"),
        located: "state Busy { state Inner; }",
    },
    {
        construct: "initialTransition",
        model: `${header}\npart def Machine { exhibit state Behaviour { transition first start then Idle; state Idle; } }`,
        emits: "redefine refers from: StateNode = start",
    },
    {
        construct: "initialTrigger",
        model: `${header}\npart def Machine { port input : Feed; exhibit state Behaviour { transition first start accept Signal via input then Idle; state Idle; } }`,
        located: "accept Signal via input",
    },
    {
        construct: "initialTrigger",
        model: `${header}\npart def Machine { port input : Feed; exhibit state Behaviour { entry; then Idle; accept Signal via input then Idle; state Idle; } }`,
        located: "accept Signal via input",
    },
    {
        construct: "initialTrigger",
        model: `${header}\npart def Machine { port input : Feed; exhibit state Behaviour { entry action init; transition first init accept Signal via input then Idle; state Idle; } }`,
        located: "accept Signal via input",
    },
    {
        construct: "transitionTarget",
        model: machine("", "state Busy { entry action setup; } transition first setup then Idle;"),
        located: "setup",
    },
    {
        construct: "entryAction",
        model: machine("", "state Busy { entry assign count := 1; }"),
        emits: "redefine contains entryAction: AssignmentAction",
    },
    {
        construct: "exitAction",
        model: machine("", "state Busy { exit assign count := 1; }"),
        emits: "redefine contains exitAction: AssignmentAction",
    },
    {
        construct: "doAction",
        model: machine("", "state Busy { do action work; }"),
        located: "do action work;",
    },
    {
        construct: "transition",
        model: machine("", "transition go first Idle then Idle;"),
        emits: "contains go: Transition subsets transitions",
    },
    {
        construct: "transitionDone",
        model: machine("", "transition first Idle then done;"),
        emits: "redefine refers to: StateNode = done",
    },
    {
        construct: "transitionTarget",
        model: machine("", "action work; transition first Idle then work;"),
        located: "work",
    },
    {
        construct: "transitionInParallel",
        model: machine(
            "",
            "state Both parallel { state Left; state Right; transition first Left then Right; }"
        ),
        located: "transition first Left then Right;",
    },
    {
        construct: "unnamedTwins",
        model: machine("", "transition first Idle then Idle; transition first Idle then Idle;"),
        located: "transition first Idle then Idle;",
    },
    {
        construct: "acceptItem",
        model: machine("", "transition first Idle accept signal : Signal via input then Idle;"),
        emits: "redefine contains acceptAction: AcceptItemAction",
    },
    {
        construct: "acceptWithoutVia",
        model: machine("", "transition first Idle accept Signal then Idle;"),
        located: "Signal",
    },
    {
        construct: "viaOther",
        model: `${machine("")}\npart def Plant { part machine : Machine; exhibit state Behaviour { entry; then Idle; state Idle; transition first Idle accept Signal via machine.input then Idle; } }`,
        located: "machine.input",
    },
    {
        construct: "acceptAfter",
        model: machine(
            "",
            "transition first Idle accept after 2 [min] then Idle; transition first Idle accept after 30 [s] then Idle;"
        ),
        emits: "redefine refers afterTime: int = 4",
    },
    {
        construct: "acceptAfterOther",
        model: machine("", "transition first Idle accept after count [s] then Idle;"),
        located: "after count [s]",
    },
    {
        construct: "acceptWhen",
        model: machine("", "transition first Idle accept when count > 2 then Idle;"),
        emits: "redefine contains acceptAction: AcceptWhenAction",
    },
    {
        construct: "acceptAt",
        model: machine("", "transition first Idle accept at count then Idle;"),
        located: "at count",
    },
    {
        construct: "guard",
        model: machine("", "transition first Idle if count < 3 then Idle;"),
        emits: "redefine contains guard: Guard",
    },
    {
        construct: "effect",
        model: machine("", "transition first Idle do assign count := count + 1 then Idle;"),
        emits: "redefine contains action: AssignmentAction",
    },
    {
        construct: "send",
        model: machine("", "transition first Idle do send new Signal() via input then Idle;"),
        emits: "redefine contains action: SendItemAction",
    },
    {
        construct: "sendTo",
        model: machine(
            "",
            "transition first Idle do send new Signal() via input to input then Idle;"
        ),
        located: "input",
    },
    {
        construct: "sendPayload",
        model: machine("", "transition first Idle do send count via input then Idle;"),
        located: "count",
    },
    {
        construct: "sendArguments",
        model: machine("", "transition first Idle do send new Signal(1) via input then Idle;"),
        located: "send new Signal(1) via input",
    },
    {
        construct: "sendArguments",
        model: machine("", "transition first Idle do send new Signal(x = 1) via input then Idle;"),
        located: "send new Signal(x = 1) via input",
    },
    {
        construct: "assignment",
        model: machine("", "transition first Idle do assign count := 2 then Idle;"),
        emits: "redefine refers attribute: Attribute = count",
    },
    {
        construct: "assignmentTarget",
        model: machine("", "transition first Idle do assign input := 2 then Idle;"),
        located: "input",
    },
    {
        construct: "compositeAction",
        model: machine(
            "",
            "state Busy { entry action { assign count := 1; send new Signal() via input; } }"
        ),
        emits: "redefine contains entryAction: CompositeAction",
    },
    {
        construct: "succession",
        model: machine(
            "",
            "state Busy { entry action { action later assign count := 2; action sooner assign count := 1; first sooner then later; } }"
        ),
        emits: "redefine refers earlierOccurrence: Occurrence = sooner",
    },
    {
        construct: "actionOther",
        model: machine("", "state Busy { entry action { if count > 1 { assign count := 1; } } }"),
        located: "if count > 1 { assign count := 1; }",
    },
    {
        construct: "actionOther",
        model: machine(
            "",
            `state Busy {
            entry action {
                then action only assign count := 1;
            }
        }`
        ),
        located: "then",
    },
    {
        construct: "actionAcceptOrControl",
        model: machine("", "state Busy { entry action { accept Signal via input; } }"),
        located: "accept Signal via input;",
    },
    {
        construct: "regionsAssignOne",
        model: machine(
            "",
            "state Both parallel { state Left { entry assign count := 1; } state Right { entry assign count := 2; } }"
        ),
        located: "assign count := 2;",
    },
    {
        construct: "literal",
        model: machine("attribute flag : Boolean := true;"),
        emits: "redefine contains value: LiteralBooleanExpression",
    },
    {
        construct: "literalReal",
        model: machine("attribute ratio : Integer := 1.5;"),
        located: "1.5",
    },
    {
        construct: "literalReal",
        model: machine("attribute ratio : Integer := 1.0;"),
        located: "1.0",
    },
    {
        construct: "literalReal",
        model: machine("attribute ratio : Integer := 1e3;"),
        located: "1e3",
    },
    {
        construct: "literalOther",
        model: machine('attribute label : Integer := "text";'),
        located: '"text"',
    },
    {
        construct: "operator",
        model: machine("attribute next : Integer := count + 1;"),
        emits: "redefine contains value: PlusOperatorExpression",
    },
    {
        construct: "operatorDivision",
        model: machine("attribute half : Integer := count / 2;"),
        emits: "redefine contains value: DivisionOperatorExpression",
    },
    {
        construct: "operatorModuloPower",
        model: machine("attribute rest : Integer := count % 2;"),
        located: "count % 2",
    },
    {
        construct: "operatorOther",
        model: machine("attribute flag : Boolean := true xor false;"),
        located: "true xor false",
    },
    {
        construct: "reference",
        model: machine("attribute next : Integer := count;"),
        emits: "redefine contains value: AttributeReferenceExpression",
    },
    {
        construct: "referenceOtherPart",
        model: `${machine("")}\npart def Plant { part machine : Machine; attribute copy : Integer := machine.count; }`,
        located: "machine.count",
    },
    {
        construct: "referenceNonAttribute",
        model: machine("attribute wrong : Integer := input;"),
        located: "input",
    },
    {
        construct: "isStateActive",
        model: checked("mustAlways(isStateActive(machine.Behaviour.Idle))"),
        emits: "redefine contains body: IsStateActiveExpression",
    },
    {
        construct: "verificationCase",
        model: checked("mustAlways(machine.count >= 0)"),
        emits: "class Check : VerificationCaseDefinition",
    },
    {
        construct: "subject",
        model: checked("mustAlways(machine.count >= 0)"),
        emits: "contains machine: Machine[1] redefines subject",
    },
    {
        construct: "subjectOther",
        model: `${machine("")}\nverification def Check { subject machine; objective { require constraint { true } } }`,
        located: "machine;",
    },
    {
        construct: "objectiveMissing",
        model: `${machine("")}\nverification def Check { subject machine : Machine; }`,
        located: "verification def Check { subject machine : Machine; }",
    },
    {
        construct: "objectiveRequire",
        model: `${machine("")}\nverification def Check { subject machine : Machine; objective { require constraint { mustAlways(machine.count >= 0) } } }`,
        emits: "contains constraint1: MustAlways subsets requiredConstraints",
    },
    {
        construct: "verify",
        model: checked("eventually(machine.count > 0)"),
        emits: "contains requirement1: Constraint subsets verifiedRequirements",
    },
    {
        construct: "verifyReference",
        model: `${machine("")}\nrequirement positive { subject machine : Machine; require constraint { mustAlways(machine.count >= 0) } }\nverification def Check { subject plant : Machine; objective { verify positive; } }`,
        emits: "redefine refers attribute: Attribute = plant.count",
    },
    {
        construct: "requirementUsage",
        model: `${machine("")}\nrequirement positive { subject machine : Machine; require constraint { true } }`,
        emits: "class Machine : Part",
    },
    {
        construct: "requireSecond",
        model: `${machine("")}\nverification def Check { subject machine : Machine; objective { verify requirement { require constraint { true } require constraint { false } } } }`,
        located: "constraint { false }",
    },
    {
        construct: "verifySecond",
        model: `${machine("")}\nverification def Check { subject machine : Machine; objective { verify requirement { require constraint { true } } verify requirement { require constraint { false } } } }`,
        located: "verify requirement { require constraint { false } }",
    },
    {
        construct: "verifyAndRequire",
        model: `${machine("")}\nverification def Check { subject machine : Machine; objective { require constraint { true } verify requirement { require constraint { false } } } }`,
        located: "constraint { true }",
    },
    {
        construct: "assume",
        model: `${machine("")}\nverification def Check { subject machine : Machine; objective { assume constraint { true } require constraint { true } } }`,
        located: "assume constraint { true }",
    },
    {
        construct: "temporal",
        model: checked("not eventually(machine.count > 5)"),
        emits: "redefine contains operand: Eventually",
    },
    {
        construct: "untemporal",
        model: checked("machine.count >= 0"),
        emits: "contains constraint1: GreaterThanOrEqualsOperatorExpression subsets requiredConstraints",
    },
    {
        construct: "temporalMixed",
        model: checked("mustAlways(machine.count >= 0) and eventually(machine.count > 1)"),
        located: "mustAlways(machine.count >= 0)",
    },
    {
        construct: "caseMember",
        model: `${machine("")}\nverification def Check { subject machine : Machine; attribute extra : Integer; objective { require constraint { true } } }`,
        located: "attribute extra : Integer;",
    },
    {
        construct: "targetTransition",
        model: machine("", "state Busy; accept Signal via input then Idle;"),
        emits: "redefine refers from: StateNode = Busy",
    },
    {
        construct: "targetTransition",
        model: machine("", "state Busy; if count > 0 then Idle;"),
        emits: "redefine refers to: StateNode = Idle",
    },
    {
        construct: "targetTransitionEffect",
        model: machine("", "state Busy; do action { assign count := 1; } then Idle;"),
        located: "do action { assign count := 1; }",
    },
    {
        construct: "targetTransition",
        model: machine("", "state Busy; accept after 2 [s] then Idle;"),
        emits: "redefine contains acceptAction: AcceptTimeoutAction",
    },
    {
        construct: "transitionTarget",
        model: machine("", "action work; transition first work then Idle;"),
        located: "work",
    },
    {
        construct: "actionOther",
        model: waiting("entry action { action setup assign count := 1; first Idle then setup; }"),
        located: "first Idle then setup;",
    },
    {
        construct: "actionOther",
        model: waiting(
            "entry action { action setup assign count := 1; action reset assign count := 0; if count > 0 then setup; }"
        ),
        located: "if count > 0 then setup;",
    },
    {
        construct: "initialTransition",
        model: `${header}\npart def Machine { attribute count : Integer := 0; exhibit state Behaviour { entry action initialize { assign count := 1; } then Idle; state Idle; } }`,
        emits: "redefine contains entryAction: CompositeAction",
    },
    {
        construct: "initialTransition",
        model: `${header}\npart def Machine { attribute count : Integer := 0; exhibit state Behaviour { entry assign count := 1; then Idle; state Idle; } }`,
        emits: "contains initial1: Transition subsets transitions",
    },
];

describe("the SysML constructs of the translation", () => {
    let shared: SysMLSharedServices;

    beforeAll(async () => {
        ({ shared } = await setupServicesWithStdlib());
        const verificationLibrary = await shared.workspace.LangiumDocuments.getOrCreateDocument(
            URI.file(path.resolve(currentDir, "..", "..", "..", "library", "Verification.sysml"))
        );
        await shared.workspace.DocumentBuilder.build([verificationLibrary], <SysMLBuildOptions>{
            validation: false,
            standalone: false,
        });
    }, 180_000);

    it("cover every construct of the registry", () => {
        const covered = new Set(
            cases.map((testCase) => {
                return testCase.construct;
            })
        );
        const missing = Object.keys(SemantifyrConstructs).filter((construct) => {
            return !covered.has(construct as SemantifyrConstructId);
        });
        expect(missing).toEqual([]);
    });

    const translate = async (
        model: string
    ): Promise<{
        oxsts: string | undefined;
        diagnostics: { code: Diagnostic["code"]; severity: Diagnostic["severity"]; text: string }[];
    }> => {
        const uri = URI.file(path.join(currentDir, "construct.sysml"));
        const document = shared.workspace.LangiumDocumentFactory.fromString(model, uri);
        shared.workspace.LangiumDocuments.addDocument(document);
        await shared.workspace.DocumentBuilder.build([document], <SysMLBuildOptions>{
            validation: false,
            standalone: false,
        });
        const mapping = mapSysMLNamespaceToSemantifyr(document.parseResult.value as Namespace);
        const diagnostics = mapping.diagnostics.map((diagnostic) => {
            return {
                code: diagnostic.code,
                severity: diagnostic.severity,
                text: document.textDocument.getText(diagnostic.range),
            };
        });
        shared.workspace.LangiumDocuments.deleteDocument(uri);
        shared.workspace.IndexManager.remove(uri);
        expect(document.parseResult.parserErrors).toHaveLength(0);
        return { oxsts: mapping.oxsts, diagnostics };
    };

    it.each(cases)("$construct", async ({ construct, model, located, emits }) => {
        const { oxsts, diagnostics } = await translate(model);
        const { outcome, warning } = SemantifyrConstructs[construct];
        if (outcome === "planned" || outcome === "unsupported") {
            expect(diagnostics).toContainEqual({
                code: construct,
                severity: DiagnosticSeverity.Error,
                text: located,
            });
            expect(oxsts).toBeUndefined();
            return;
        }
        expect(diagnostics).toEqual(
            warning
                ? [{ code: construct, severity: DiagnosticSeverity.Warning, text: located }]
                : []
        );
        if (emits !== undefined) {
            const lines = oxsts?.split("\n").map((line) => {
                return line.trim().replace(/ \{$/, "");
            });
            expect(lines).toContain(emits);
        }
        expect(oxsts).toBeDefined();
    });

    it.each(errorCases)("$error", async ({ error, model, located }) => {
        const { oxsts, diagnostics } = await translate(model);
        expect(diagnostics).toContainEqual({
            code: error,
            severity: DiagnosticSeverity.Error,
            text: located,
        });
        expect(oxsts).toBeUndefined();
    });

    // each transition of the OXSTS as `name: from -> to`
    const transitions = async (model: string): Promise<string[]> => {
        const { oxsts, diagnostics } = await translate(model);
        expect(diagnostics).toEqual([]);
        const lines = (oxsts ?? "").split("\n").map((line) => {
            return line.trim();
        });
        return lines.flatMap((line, index) => {
            const name = /^contains (\w+): Transition subsets transitions/.exec(line)?.[1];
            if (name === undefined) {
                return [];
            }
            const end = (kind: string): string | undefined => {
                return lines
                    .slice(index + 1)
                    .find((member) => {
                        return member.startsWith(`redefine refers ${kind}: StateNode = `);
                    })
                    ?.split(" = ")[1];
            };
            return [`${name}: ${end("from")} -> ${end("to")}`];
        });
    };

    it("takes a transition without `first` from the closest previous state usage, a transition in between not counting", async () => {
        const model = machine(
            "",
            "state Busy; transition first Idle then Busy; accept Signal via input then Idle;"
        );

        expect(await transitions(model)).toEqual([
            "initial1: start -> Idle",
            "transition1: Idle -> Busy",
            "transition2: Busy -> Idle",
        ]);
    });

    it("takes every transition between the entry action and the next state usage as initial", async () => {
        const model = `${header}\npart def Machine { attribute isInitOff : Boolean := true; exhibit state Behaviour { entry; if isInitOff then Off; if not isInitOff then On; state Off; if isInitOff then On; state On; } }`;

        expect(await transitions(model)).toEqual([
            "initial1: start -> Off",
            "initial2: start -> On",
            "transition1: Off -> On",
        ]);
    });

    it("takes a transition whose `first` names its owner's entry action as initial, as the shorthand", async () => {
        const named = `${header}\npart def Machine { attribute isInitOff : Boolean := true; exhibit state Behaviour { entry action init; transition first init if isInitOff then Off; transition first init if not isInitOff then On; state Off; state On; } }`;
        const shorthand = `${header}\npart def Machine { attribute isInitOff : Boolean := true; exhibit state Behaviour { entry action init; if isInitOff then Off; if not isInitOff then On; state Off; state On; } }`;

        expect(await transitions(named)).toEqual([
            "initial1: start -> Off",
            "initial2: start -> On",
        ]);
        expect((await translate(named)).oxsts).toEqual((await translate(shorthand)).oxsts);
    });

    it("reaches the ports, parts and attributes a part definition inherits as its own", async () => {
        const model = `
${header}
part def Base {
    port input : Feed;
    port output : ~Feed;
    attribute count : Integer := 0;
}
part def Machine :> Base {
    exhibit state Behaviour {
        entry; then Idle;
        state Idle;
        transition first Idle accept Signal via input do action {
            assign count := count + 1;
            send new Signal() via output;
        } then Idle;
    }
}
part def Plant {
    part upstream : Machine;
    part downstream : Machine;
}
part def Line :> Plant {
    interface upstream.output to downstream.input;
}
`;
        const { oxsts, diagnostics } = await translate(model);
        const lines = (oxsts ?? "").split("\n").map((line) => {
            return line.trim().replace(/ \{$/, "");
        });

        expect(diagnostics).toEqual([]);
        expect(lines).toEqual(
            expect.arrayContaining([
                "redefine refers viaPort: Port = input",
                "redefine refers viaPort: Port = output",
                "redefine refers attribute: Attribute = count",
                "redefine refers source: Port = upstream.output",
                "redefine refers target: Port = downstream.input",
            ])
        );
    });

    it.each([
        "interface a.output to b.input;",
        "interface connect a.output to b.input;",
        "interface link connect a.output to b.input;",
        "interface link connect supplier ::> a.output to consumer ::> b.input;",
    ])("emits the two ends of `%s` as written", async (usage) => {
        const { oxsts, diagnostics } = await translate(plant(usage));

        expect(diagnostics).toEqual([]);
        expect(oxsts).toMatch(`: Interface subsets interfaces {
        redefine refers source: Port = a.output
        redefine refers target: Port = b.input
    }
`);
    });

    it("renames a part named children or parent, also in a part definition that specializes another", async () => {
        const model = `
part def Leaf;
part def Base {
    part parent : Leaf;
}
part def Special :> Base {
    part children : Leaf;
}
`;
        const { oxsts, diagnostics } = await translate(model);
        const lines = (oxsts ?? "").split("\n").map((line) => {
            return line.trim();
        });

        expect(diagnostics).toEqual([]);
        expect(lines).toEqual(
            expect.arrayContaining([
                "contains parent_1: Leaf subsets parts",
                "contains children_1: Leaf subsets parts",
            ])
        );
        expect(lines.join("\n")).not.toMatch(/contains (parent|children):/);
    });

    it("emits the exhibited states of a part definition and of its supertype as written", async () => {
        const model = `
${header}
part def Base {
    exhibit state Supervising;
}
part def Machine :> Base {
    exhibit state Working;
}
`;
        const { oxsts, diagnostics } = await translate(model);
        const lines = (oxsts ?? "").split("\n").map((line) => {
            return line.trim().replace(/ \{$/, "");
        });

        expect(diagnostics).toEqual([]);
        expect(lines).toEqual(
            expect.arrayContaining([
                "contains Supervising: ExhibitedState subsets exhibitState",
                "contains Working: ExhibitedState subsets exhibitState",
            ])
        );
    });

    it("skips a member other than a transition between the state usage and a transition without `first`", async () => {
        const model = machine("", "state Busy; exit action e; then Idle;");

        expect(await transitions(model)).toEqual([
            "initial1: start -> Idle",
            "transition1: Busy -> Idle",
        ]);
    });

    it("emits a plain state in the part's owned states beside the exhibited ones, so a specialization exhibiting another keeps both", async () => {
        const model = `
${header}
part def Base {
    state supervising {
        entry; then Idle;
        state Idle;
    }
}
part def Machine :> Base {
    exhibit state working {
        entry; then Busy;
        state Busy;
    }
}
`;
        const { oxsts, diagnostics } = await translate(model);

        expect(diagnostics).toEqual([]);
        expect(oxsts).toContain(`class Base : Part {
    contains supervising: ExhibitedState subsets ownedStates {
        contains Idle: State subsets states
        contains initial1: Transition subsets transitions {
            redefine refers from: StateNode = start
            redefine refers to: StateNode = Idle
        }
    }
}
`);
        expect(oxsts).toContain(`class Machine : Base {
    contains working: ExhibitedState subsets exhibitState {
        contains Busy: State subsets states
        contains initial1: Transition subsets transitions {
            redefine refers from: StateNode = start
            redefine refers to: StateNode = Busy
        }
    }
}
`);
    });

    it.each([
        { transitions: "", timeUnit: "1 [s]" },
        {
            transitions:
                "transition first Idle accept after 2 [min] then Idle; transition first Idle accept after 30 [s] then Idle;",
            timeUnit: "30 [s]",
        },
        {
            transitions: "transition first Idle accept after 0.5 [s] then Idle;",
            timeUnit: "0.5 [s]",
        },
    ])("states the time unit $timeUnit on the verification case", async (model) => {
        const { oxsts } = await translate(
            checked("machine.count >= 0", machine("", model.transitions))
        );

        expect(oxsts).toContain(`redefine refers timeUnit: string = "${model.timeUnit}"`);
    });

    it("emits every attribute value with the flags its keywords set, the class following the attribute's type alone", async () => {
        const model = `
${header}
part def Machine {
    attribute bound : Integer = 1;
    attribute initial : Integer := 2;
    attribute fallback : Integer default 3;
    attribute initialFallback : Integer default := 4;
    attribute free : Boolean;
}
`;
        const { oxsts, diagnostics } = await translate(model);

        expect(diagnostics).toEqual([]);
        expect(oxsts).toContain(`class Machine : Part {
    contains bound: IntegerAttribute subsets attributes {
        redefine contains value: LiteralIntegerExpression {
            redefine refers value: int = 1
        }
    }
    contains initial: IntegerAttribute subsets attributes {
        redefine refers isInitial: bool = true
        redefine contains value: LiteralIntegerExpression {
            redefine refers value: int = 2
        }
    }
    contains fallback: IntegerAttribute subsets attributes {
        redefine refers isDefault: bool = true
        redefine contains value: LiteralIntegerExpression {
            redefine refers value: int = 3
        }
    }
    contains initialFallback: IntegerAttribute subsets attributes {
        redefine refers isDefault: bool = true
        redefine refers isInitial: bool = true
        redefine contains value: LiteralIntegerExpression {
            redefine refers value: int = 4
        }
    }
    contains free: BooleanAttribute subsets attributes
}
`);
    });

    it("emits a composite action's children and successions as written, in source order, a cycle included", async () => {
        const model = `
${header}
part def Machine {
    attribute count : Integer := 0;
    exhibit state Behaviour {
        entry; then Idle;
        state Idle {
            entry action steps {
                action later assign count := 2;
                action sooner assign count := 1;
                first sooner then later;
                action waypoint;
                first later then waypoint;
                then action last;
                first last then sooner;
            }
        }
    }
}
`;
        const { oxsts, diagnostics } = await translate(model);

        expect(diagnostics).toEqual([]);
        expect(oxsts).toContain(`            redefine contains entryAction: CompositeAction {
                contains later: AssignmentAction subsets subactions {
                    redefine refers attribute: Attribute = count
                    redefine contains expression: LiteralIntegerExpression {
                        redefine refers value: int = 2
                    }
                }
                contains sooner: AssignmentAction subsets subactions {
                    redefine refers attribute: Attribute = count
                    redefine contains expression: LiteralIntegerExpression {
                        redefine refers value: int = 1
                    }
                }
                contains succession1: Succession subsets successions {
                    redefine refers earlierOccurrence: Occurrence = sooner
                    redefine refers laterOccurrence: Occurrence = later
                }
                contains waypoint: CompositeAction subsets subactions
                contains succession2: Succession subsets successions {
                    redefine refers earlierOccurrence: Occurrence = later
                    redefine refers laterOccurrence: Occurrence = waypoint
                }
                contains succession3: Succession subsets successions {
                    redefine refers earlierOccurrence: Occurrence = waypoint
                    redefine refers laterOccurrence: Occurrence = last
                }
                contains last: CompositeAction subsets subactions
                contains succession4: Succession subsets successions {
                    redefine refers earlierOccurrence: Occurrence = last
                    redefine refers laterOccurrence: Occurrence = sooner
                }
            }
`);
    });

    // each succession of the OXSTS as `earlier -> later`
    const successions = async (body: string): Promise<string[]> => {
        const { oxsts, diagnostics } = await translate(`
${header}
part def Machine {
    attribute count : Integer := 0;
    exhibit state Behaviour {
        entry; then Idle;
        state Idle {
            entry action steps {${body}
            }
        }
    }
}
`);
        expect(diagnostics).toEqual([]);
        const lines = (oxsts ?? "").split("\n").map((line) => {
            return line.trim();
        });
        const ends = (feature: string): string[] => {
            return lines.flatMap((line) => {
                const end = new RegExp(`^redefine refers ${feature}: Occurrence = (.+)$`).exec(
                    line
                );
                return end ? [end[1]] : [];
            });
        };
        const later = ends("laterOccurrence");
        return ends("earlierOccurrence").map((earlier, index) => {
            return `${earlier} -> ${later[index]}`;
        });
    };

    it.each([
        {
            form: "`first start then a`",
            body: `
                action a assign count := 1;
                first start then a;`,
            ends: ["start -> a"],
        },
        {
            form: "`first a then done`",
            body: `
                action a assign count := 1;
                first a then done;`,
            ends: ["a -> done"],
        },
        {
            form: "`then done` after an action",
            body: `
                action a assign count := 1;
                then done;`,
            ends: ["a -> done"],
        },
        {
            form: "`first start; then action a`",
            body: `
                first start;
                then action a assign count := 1;`,
            ends: ["start -> a"],
        },
        {
            form: "a nested end, `first a.x then b`",
            body: `
                action a {
                    action x assign count := 1;
                }
                action b assign count := 2;
                first a.x then b;`,
            ends: ["a.x -> b"],
        },
    ])("emits $form with its ends as written", async ({ body, ends }) => {
        expect(await successions(body)).toEqual(ends);
    });
});
