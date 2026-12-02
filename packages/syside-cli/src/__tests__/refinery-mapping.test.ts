import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AstUtils, type AstNode } from "langium";
import { ast, type ElementMeta } from "syside-languageserver";
import { mapModel, type MappedModel } from "../refinery-mapping.js";
import { readValidator } from "../refinery-util.js";
import { buildWorkspace, loadStandardLibrary } from "../semantifyr-util.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const stdlibPath = path.join(repoRoot, "SysML-v2-Release", "sysml.library");

const model = `
package Mapping {
    action def Steps {
        action a;
        action b;
        first a;
        then b;
        decide;
            if true then a;
    }
    attribute zero = 0;
    attribute half = 1.5;
    part def Context {
        part sender {
            event occurrence sent;
        }
        part receiver {
            event occurrence received;
        }
        message of Signal from sender.sent to receiver.received;
        item def Signal;
    }
}
`;

describe("the mapping onto the validator's metamodel", () => {
    let directory: string;
    let root: ast.Namespace;
    let mapped: MappedModel;

    function nodeOf(element: ElementMeta | undefined): string {
        const found = Array.from(mapped.nodes).find(([, candidate]) => {
            return candidate === element;
        });
        if (!found) throw new Error("the element is not mapped");
        return `'${found[0]}'`;
    }

    function find<T extends AstNode>(predicate: (node: AstNode) => node is T): T[] {
        return AstUtils.streamAst(root).filter(predicate).toArray();
    }

    beforeAll(async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), "refinery-mapping-"));
        const file = path.join(directory, "model.sysml");
        await fs.writeFile(file, model);
        const services = await loadStandardLibrary(stdlibPath);
        const [built] = await buildWorkspace(services, directory, [file]);
        if (!built) throw new Error("the model does not validate");
        root = built;
        mapped = mapModel([root], (await readValidator([], [])).configuration);
    }, 300_000);

    afterAll(async () => {
        await fs.rm(directory, { recursive: true });
    });

    it("maps the empty source end of a shorthand succession as a reference usage", () => {
        const [succession] = find(ast.isSuccessionAsUsage);
        const end = succession.$meta.connectorEnds()[0];

        expect(mapped.text).toContain(`ReferenceUsage(${nodeOf(end)}).`);
    });

    it("maps the succession of a transition as a succession", () => {
        const [transition] = find(ast.isTransitionUsage);
        const succession = transition.$meta.then?.element();

        expect(mapped.text).toContain(`Succession(${nodeOf(succession)}).`);
    });

    it("maps number literals as integers or rationals with their values", () => {
        const [zero, half] = find(ast.isLiteralNumber).map((literal) => {
            return nodeOf(literal.$meta);
        });

        expect(mapped.text).toContain(`LiteralInteger(${zero}).`);
        expect(mapped.text).toContain(`LiteralExpression::value(${zero}): "0".`);
        expect(mapped.text).toContain(`LiteralRational(${half}).`);
        expect(mapped.text).toContain(`LiteralExpression::value(${half}): "1.5".`);
    });

    it("maps the payload of a message under its metamodel name", () => {
        const [payload] = find(ast.isItemFeature);

        expect(mapped.text).toContain(`PayloadFeature(${nodeOf(payload.$meta)}).`);
    });

    it("gives a feature chain the owner of the subsetting that owns it", () => {
        const [subsetting] = find(ast.isReferenceSubsetting).filter((candidate) => {
            return candidate.targetChain !== undefined;
        });
        const chain = subsetting.$meta.element();

        expect(mapped.text).toContain(
            `Element::owner(${nodeOf(chain)}, ${nodeOf(subsetting.$meta.source())}).`
        );
    });
});
