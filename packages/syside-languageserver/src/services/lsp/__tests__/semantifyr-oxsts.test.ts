import { describe, expect, it } from "vitest";
import {
    libraryClasses,
    NameScope,
    OxstsNode,
    partMembers,
    stateMembers,
    transitionMembers,
} from "../semantifyr/SemantifyrOxsts.js";

describe("the names the semantic library reserves", () => {
    it.each([
        { owner: "part", members: partMembers, name: "sendTimeSignals" },
        { owner: "state", members: stateMembers, name: "sendTimeSignals" },
        { owner: "transition", members: transitionMembers, name: "sendTimeSignal" },
    ])("rename a $owner's element named $name", ({ members, name }) => {
        expect(new NameScope(members).claim(name, "element")).toBe(`${name}_1`);
    });

    it.each(["children", "parent"])("rename an element named %s", (name) => {
        const root = new OxstsNode(undefined, "model", () => "", [], true);
        const node = new OxstsNode(root, "Part", () => "", [], true);
        expect(node.scope.claim(name, "element")).toBe(`${name}_1`);
    });

    it.each(["children", "parent"])("keep a definition named %s", (name) => {
        const root = new OxstsNode(undefined, "model", () => "", [], true);
        expect(root.scope.claim(name, "Definition")).toBe(name);
    });

    it("rename a state named enclosingState", () => {
        expect(new NameScope(stateMembers).claim("enclosingState", "state")).toBe(
            "enclosingState_1"
        );
    });

    it("keep a class name the library no longer declares", () => {
        expect(
            new NameScope(libraryClasses).claim("ConstraintReferenceExpression", "element")
        ).toBe("ConstraintReferenceExpression");
    });
});
