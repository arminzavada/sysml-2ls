import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SysMLSharedServices } from "syside-languageserver";
import { checkPatterns, readValidator, type PatternFinding } from "../refinery-util.js";
import { buildWorkspace, loadStandardLibrary } from "../semantifyr-util.js";

const sourceDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(sourceDirectory, "..", "..", "..");
const stdlibPath = path.join(repoRoot, "SysML-v2-Release", "sysml.library");
const examples = path.join(sourceDirectory, "sysmlv2-validator", "example_models");

function summary(finding: PatternFinding): string {
    const elements = finding.elements.map((element) => {
        return element.qualifiedName || `${element.location?.line}:${element.location?.column}`;
    });
    return `${finding.pattern}(${elements.join(", ")})`;
}

const cases: [string, string, string[]][] = [
    [
        "P1",
        "Pitfall1_Test",
        ["P1_PackageLevelStructuralUsage(Pitfall1_faulty, Pitfall1_faulty::spacecraft)"],
    ],
    ["P1", "Pitfall1_Test_Control", []],
    [
        "P2",
        "Pitfall2_Test",
        [
            "P2_MsgEndDirectlyOnPart(5:5, 6:14, Pitfall2_faulty::Context::environment)",
            "P2_MsgEndDirectlyOnPart(5:5, 6:29, Pitfall2_faulty::Context::droneSystem)",
            "P2_MsgHasNonEventEnd(5:5, 6:14)",
            "P2_MsgHasNonEventEnd(5:5, 6:29)",
        ],
    ],
    ["P2", "Pitfall2_Test_Control", []],
    [
        "P3",
        "Pitfall3_Test",
        [
            "P3_SubsettingUsageNoExplicitMultiplicity(Pitfall3_faulty::Bicycle::frontWheel, Pitfall3_faulty::Bicycle::wheels)",
            "P3_SubsettingUsageNoExplicitMultiplicity(Pitfall3_faulty::Bicycle::rearWheel, Pitfall3_faulty::Bicycle::wheels)",
        ],
    ],
    ["P3", "Pitfall3_Test_Control", []],
    [
        "P4",
        "Pitfall4_Test",
        ["P4_ThenTrapStarFromSingleSource(Pitfall4_faulty, Actions::Action::start)"],
    ],
    ["P4", "Pitfall4_Test_Control", []],
    [
        "FlowValidationPatterns",
        "FlowValidationExamples",
        [
            "MultipleIncomingOnNonControlNode(FlowValidationExample::BadMultipleIncoming, FlowValidationExample::BadMultipleIncoming::badTarget)",
            "MultipleOutgoingOnNonControlNode(FlowValidationExample::BadMultipleOutgoing, FlowValidationExample::BadMultipleOutgoing::badSource)",
        ],
    ],
    [
        "SuccessionMultiplicity",
        "SuccessionMultiplicity_Test",
        [
            "SuccessionUsageHasNoExplicitEndMultiplicity(SuccessionMultiplicityTest::defaultStartToStep1)",
            "SuccessionUsageHasOneEndWithoutExplicitMultiplicity(SuccessionMultiplicityTest::explicitTargetOnly)",
            "SuccessionUsageHasOneEndWithoutExplicitMultiplicity(SuccessionMultiplicityTest::explicitSourceOnly)",
        ],
    ],
];

describe("check-patterns with Refinery on the validator's example models", () => {
    const refinery = process.env.REFINERY_CLI ?? "";
    let services: SysMLSharedServices;

    beforeAll(async () => {
        if (!fs.existsSync(refinery)) {
            throw new Error(
                "REFINERY_CLI must name Refinery's command line, refinery-generator-cli"
            );
        }
        services = await loadStandardLibrary(stdlibPath);
    }, 300_000);

    it.each(cases)(
        "%s finds in %s exactly what it should",
        async (pattern, model, expected) => {
            const roots = await buildWorkspace(services, examples, [
                path.join(examples, `${model}.sysml`),
            ]);
            const [root] = roots;
            if (!root) throw new Error(`${model} does not validate`);

            const report = await checkPatterns(
                [root],
                await readValidator([pattern], []),
                refinery
            );

            expect(report.findings.map(summary)).toEqual(expected);
        },
        300_000
    );

    describe("with a pattern file of one's own", () => {
        let directory: string;

        beforeAll(async () => {
            directory = await fsp.mkdtemp(path.join(os.tmpdir(), "check-patterns-"));
            await fsp.writeFile(
                path.join(directory, "Model.sysml"),
                `package Model {
    part def Bare;
    part def Plugged {
        port socket;
    }
    part bare : Bare;
}
`
            );
            await fsp.writeFile(
                path.join(directory, "Portless.pat"),
                `pred ownsPort(definition) <->
    PortUsage(port),
    Element::owner(port, definition).

% message: The part definition {definition} has no port.
error portlessPartDefinition(definition) <->
    PartDefinition(definition),
    !ownsPort(definition).
`
            );
        });

        afterAll(async () => {
            await fsp.rm(directory, { recursive: true });
        });

        it("finds its matches beside the validator's patterns, in its own words", async () => {
            const [root] = await buildWorkspace(services, directory, [
                path.join(directory, "Model.sysml"),
            ]);
            if (!root) throw new Error("the model does not validate");

            const report = await checkPatterns(
                [root],
                await readValidator(["P1"], [path.join(directory, "Portless.pat")]),
                refinery
            );

            expect(report.findings.map(summary)).toEqual([
                "P1_PackageLevelStructuralUsage(Model, Model::bare)",
                "portlessPartDefinition(Model::Bare)",
            ]);
            expect(report.findings[1].message).toBe(
                "The part definition Bare (PartDefinition) has no port."
            );
        }, 300_000);
    });
});
