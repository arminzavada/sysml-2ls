import { describe, expect, it } from "vitest";
import { findSemantifyrSysMLElements } from "../semantifyr/SemantifyrMapper.js";

const nameMap = {
    modelHash: "fnv1a64:0000000000000000",
    package: "semantifyr::sysml::model",
    tick: {
        value: "1",
        unit: "s",
    },
    entries: [
        {
            sysml: "Library::Lamp",
            oxsts: "semantifyr::sysml::model::Lamp",
            document: "library/Lamp.sysml",
        },
    ],
};

describe("findSemantifyrSysMLElements", () => {
    it("answers the SysML element the name map pairs with a name", () => {
        expect(
            findSemantifyrSysMLElements({
                nameMap,
                names: ["semantifyr::sysml::model::Lamp"],
            })
        ).toEqual([
            {
                path: "Library::Lamp",
                document: "library/Lamp.sysml",
            },
        ]);
    });

    it("answers the closest element around a name the name map has no entry for", () => {
        expect(
            findSemantifyrSysMLElements({
                nameMap,
                names: ["semantifyr::sysml::model::Lamp::Behaviour::guard::expression"],
            })
        ).toEqual([
            {
                path: "Library::Lamp",
                document: "library/Lamp.sysml",
            },
        ]);
    });

    it("answers nothing for a name in no entry of the name map", () => {
        expect(
            findSemantifyrSysMLElements({
                nameMap,
                names: ["semantifyr::sysml::model::Switch"],
            })
        ).toEqual([null]);
    });
});
