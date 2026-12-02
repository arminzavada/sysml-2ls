import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPatternsAction, readValidator } from "../refinery-util.js";

const sourceDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stdlibPath = path.resolve(
    sourceDirectory,
    "..",
    "..",
    "..",
    "SysML-v2-Release",
    "sysml.library"
);
const model = path.join(
    sourceDirectory,
    "sysmlv2-validator",
    "example_models",
    "Pitfall1_Test.sysml"
);

describe("check-patterns", () => {
    beforeEach(() => {
        vi.spyOn(process, "exit").mockImplementation((code) => {
            throw new Error(`exit ${code}`);
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("exits non-zero when Refinery's command line is not given", async () => {
        await expect(
            checkPatternsAction(stdlibPath, [model], { pattern: [], patternFile: [] })
        ).rejects.toThrow("exit 1");
    });

    it("exits non-zero when Refinery's command line does not exist", async () => {
        const options = {
            pattern: [],
            patternFile: [],
            refinery: path.join(sourceDirectory, "missing-refinery"),
        };

        await expect(checkPatternsAction(stdlibPath, [model], options)).rejects.toThrow("exit 1");
    });

    it("interprets every error pattern of the validator by a template", async () => {
        const validator = await readValidator([], []);
        const errors = validator.patterns
            .filter((pattern) => {
                return pattern.kind === "error";
            })
            .map((pattern) => {
                return pattern.name;
            });

        expect(errors.sort()).toEqual(Object.keys(validator.templates).sort());
    });

    it.each([
        [
            "without a message line",
            "error bare(definition) <->\n    PartDefinition(definition).\n",
            'the error pattern bare has no "% message:" line',
        ],
        [
            "whose message names no parameter",
            "% message: The part definition {part} is bare.\nerror bare(definition) <->\n    PartDefinition(definition).\n",
            "the message of bare names {part}, which is no parameter",
        ],
    ])("refuses an error pattern of a pattern file %s", async (_case, text, reason) => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), "check-patterns-"));
        try {
            const file = path.join(directory, "Bare.pat");
            await fs.writeFile(file, text);

            await expect(readValidator([], [file])).rejects.toThrow(reason);
        } finally {
            await fs.rm(directory, { recursive: true });
        }
    });
});
