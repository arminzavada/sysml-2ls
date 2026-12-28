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
        model: `${machine("")}\npart def Plant { part a : Machine; part b : Machine; connect a.input to b.input; }`,
        located: "connect a.input to b.input;",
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
        construct: "flow",
        model: `${machine("port output : ~Feed;")}\npart def Plant { part a : Machine; part b : Machine; flow from a.output to b.input; }`,
        emits: "redefine refers source: Port = a.output",
    },
    {
        construct: "flowItemType",
        model: `${machine("port output : ~Feed;")}\npart def Plant { part a : Machine; part b : Machine; flow of Signal from a.output to b.input; }`,
        emits: "redefine refers target: Port = b.input",
    },
    {
        construct: "flowSuccession",
        model: `${machine("port output : ~Feed;")}\npart def Plant { part a : Machine; part b : Machine; succession flow from a.output to b.input; }`,
        emits: "contains flow1: SuccessionFlow subsets flows",
    },
    {
        construct: "flowEnd",
        model: `${machine("port output : ~Feed;")}\npart def Plant { port feed : Feed; part b : Machine; flow from feed to b.input; }`,
        located: "feed",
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
        emits: "contains exhibit1: ExhibitReference subsets exhibits",
    },
    {
        construct: "exhibitStateReferenced",
        model: `${header}\npart def Monitor { state supervising; }\npart def Machine :> Monitor { exhibit supervising; }`,
        emits: "redefine refers state: AbstractState = supervising",
    },
    {
        construct: "exhibitStateOther",
        model: `${header}\npart def Monitor { state supervising; }\npart def Machine { part monitor : Monitor; exhibit monitor.supervising; }`,
        located: "exhibit monitor.supervising;",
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
        construct: "initialTransition",
        model: `${header}\npart def Machine { exhibit state Behaviour { transition first start then Idle; state Idle; } }`,
        emits: "redefine refers first: Occurrence = start",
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
        emits: "contains positive: Constraint subsets verifiedRequirements",
    },
    {
        construct: "requirementSubject",
        model: `${machine("")}\nrequirement positive { subject machine : Machine; require constraint { mustAlways(machine.count >= 0) } }\nverification def Check { subject plant : Machine; objective { verify positive; } }`,
        emits: "refers machine: Machine = subject as Machine",
    },
    {
        construct: "requirementUsage",
        model: `${machine("")}\nrequirement positive { subject machine : Machine; require constraint { true } }`,
        emits: "class Machine : Part",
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
        construct: "caseMember",
        model: `${machine("")}\nverification def Check { subject machine : Machine; attribute extra : Integer; objective { require constraint { true } } }`,
        located: "attribute extra : Integer;",
    },
    {
        construct: "targetTransition",
        model: machine("", "state Busy; accept Signal via input then Idle;"),
        emits: "redefine contains acceptAction: AcceptItemAction",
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
        emits: "redefine contains entryAction: AssignmentAction",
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

    it("emits each transition with its place among the state's members and with what its `first` names, and nothing without `first`", async () => {
        const { oxsts, diagnostics } = await translate(`
${header}
part def Machine {
    exhibit state Behaviour {
        entry action init;
        then Idle;
        state Idle;
        then Busy;
        state Busy;
        transition first init then Busy;
        transition first start then Idle;
        transition back first Busy then Idle;
    }
}
`);

        expect(diagnostics).toEqual([]);
        expect(oxsts).toContain(`class Machine : Part {
    contains Behaviour: ExhibitedState subsets exhibitState {
        redefine contains entryAction: CompositeAction {
            redefine refers memberPosition: int = 0
        }
        contains Idle: State subsets states {
            redefine refers memberPosition: int = 2
        }
        contains Busy: State subsets states {
            redefine refers memberPosition: int = 4
        }
        contains transition1: Transition subsets transitions {
            redefine refers memberPosition: int = 1
            redefine refers to: StateNode = Idle
        }
        contains transition2: Transition subsets transitions {
            redefine refers memberPosition: int = 3
            redefine refers to: StateNode = Busy
        }
        contains transition3: Transition subsets transitions {
            redefine refers memberPosition: int = 5
            redefine refers first: Occurrence = entryAction
            redefine refers to: StateNode = Busy
        }
        contains transition4: Transition subsets transitions {
            redefine refers memberPosition: int = 6
            redefine refers first: Occurrence = start
            redefine refers to: StateNode = Idle
        }
        contains back: Transition subsets transitions {
            redefine refers memberPosition: int = 7
            redefine refers first: Occurrence = Busy
            redefine refers to: StateNode = Idle
        }
    }
}
`);
    });

    it("emits what the library judges as written", async () => {
        const { oxsts, diagnostics } = await translate(`
${header}
part def Machine {
    port input : Feed;
    attribute limit : Integer = 3;
    exhibit state Behaviour {
        then Regions;
        entry;
        accept Signal via input if false do assign limit := 4 then Regions;
        state Regions parallel {
            state Left { state Inner; entry assign limit := 1; }
            state Right { entry assign limit := 2; }
            transition first Left then Right;
        }
    }
}
verification def Check {
    subject machine : Machine;
    objective {
        require constraint { mustAlways(machine.limit > 0) and eventually(machine.limit > 1) }
        require constraint { true }
        verify requirement;
        verify requirement { require constraint { false } require constraint { true } }
    }
}
verification def Unchecked {
    subject machine : Machine;
}
`);

        expect(diagnostics).toEqual([]);
        expect(oxsts).toContain(`        contains transition2: Transition subsets transitions {
            redefine refers memberPosition: int = 2
            redefine refers to: StateNode = Regions
            redefine contains acceptAction: AcceptItemAction {
                redefine refers viaPort: Port = input
                redefine refers payload: Item = global_Signal
            }
            redefine contains guard: Guard {
                redefine contains expression: LiteralBooleanExpression {
                    redefine refers value: bool = false
                }
            }
            redefine contains action: AssignmentAction {
                redefine refers attribute: Attribute = limit
`);
        expect(oxsts).toContain(`            contains transition1: Transition subsets transitions {
                redefine refers memberPosition: int = 2
                redefine refers first: Occurrence = Left
                redefine refers to: StateNode = Right
            }
`);
        expect(oxsts)
            .toContain(`        contains requirement1: Constraint subsets verifiedRequirements
        contains requirement2: Constraint subsets verifiedRequirements {
            contains constraint1: LiteralBooleanExpression subsets requiredConstraints {
                redefine refers value: bool = false
            }
            contains constraint2: LiteralBooleanExpression subsets requiredConstraints {
                redefine refers value: bool = true
            }
        }
`);
        expect(oxsts).toContain(`class Unchecked : VerificationCaseDefinition {
    redefine refers timeUnit: string = "1 [s]"
    contains machine: Machine[1] redefines subject
}
`);
    });

    it("follows the name an `exhibit s;` takes from its state to the state", async () => {
        const { oxsts, diagnostics } = await translate(`
${header}
part def Monitor {
    state supervising { entry; then Watching; state Watching; }
}
part def Machine :> Monitor {
    exhibit supervising;
}
verification def Check {
    subject machine : Machine;
    objective {
        require constraint { isStateActive(machine.supervising.Watching) }
    }
}
`);

        expect(diagnostics).toEqual([]);
        expect(oxsts).toContain(
            "redefine refers state: AbstractState = machine.supervising.Watching"
        );
    });

    it("emits the subject of an objective and of a requirement under its own name, which its constraints read", async () => {
        const { oxsts, diagnostics } = await translate(`
${machine("")}
requirement positive {
    subject observed : Machine;
    require constraint { observed.count >= 0 }
}
verification def Check {
    subject plant : Machine;
    objective {
        subject checked : Machine;
        verify positive;
        verify requirement { require constraint { checked.count >= plant.count } }
    }
}
`);
        const lines = (oxsts ?? "").split("\n").map((line) => {
            return line.trim();
        });

        expect(diagnostics).toEqual([]);
        expect(lines).toEqual(
            expect.arrayContaining([
                "refers checked: Machine = subject as Machine",
                "refers observed: Machine = subject as Machine",
                "redefine refers attribute: Attribute = observed.count",
                "redefine refers attribute: Attribute = checked.count",
                "redefine refers attribute: Attribute = plant.count",
            ])
        );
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
    flow from upstream.output to downstream.input;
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
        redefine contains entryAction: Action {
            redefine refers memberPosition: int = 0
        }
        contains Idle: State subsets states {
            redefine refers memberPosition: int = 2
        }
        contains transition1: Transition subsets transitions {
            redefine refers memberPosition: int = 1
            redefine refers to: StateNode = Idle
        }
    }
}
`);
        expect(oxsts).toContain(`class Machine : Base {
    contains working: ExhibitedState subsets exhibitState {
        redefine contains entryAction: Action {
            redefine refers memberPosition: int = 0
        }
        contains Busy: State subsets states {
            redefine refers memberPosition: int = 2
        }
        contains transition1: Transition subsets transitions {
            redefine refers memberPosition: int = 1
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
                redefine refers memberPosition: int = 0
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
