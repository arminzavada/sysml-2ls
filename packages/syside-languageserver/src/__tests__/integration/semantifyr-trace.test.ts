import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { URI } from "vscode-uri";
import type { LangiumDocument } from "langium";
import type { Diagnostic } from "vscode-languageserver";
import type { SysMLSharedServices } from "../../services/services.js";
import type { SysMLBuildOptions } from "../../services/shared/workspace/document-builder.js";
import { setupServicesWithStdlib } from "./stdlib-fixture.js";
import {
    mapSemantifyrTraceToSysML,
    mapSysMLNamespaceToSemantifyr,
} from "../../services/lsp/semantifyr/SemantifyrMapper.js";
import type {
    SemantifyrReport,
    SemantifyrReportTrace,
} from "../../services/lsp/semantifyr/SemantifyrTraceInput.js";
import {
    hashModelText,
    type SemantifyrNameMap,
} from "../../services/lsp/semantifyr/SemantifyrNameMap.js";
import type { Namespace } from "#generated/ast.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const modelsRoot = path.resolve(currentDir, "..", "resources", "semantifyr-models");

interface Reference {
    report: SemantifyrReport;
    nameMap: SemantifyrNameMap;
}

describe("Semantifyr trace generation", () => {
    let shared: SysMLSharedServices;
    let model: Namespace;
    let reference: Reference;

    async function read<T>(name: string): Promise<T> {
        return JSON.parse(await fs.readFile(path.join(modelsRoot, "etc", name), "utf-8")) as T;
    }

    function generate(changes: Partial<Reference> = {}): string {
        return mapSemantifyrTraceToSysML(model, { ...structuredClone(reference), ...changes });
    }

    function withTrace(change: (trace: SemantifyrReportTrace) => void): Partial<Reference> {
        const report = structuredClone(reference.report);
        change(report.trace!);
        return { report };
    }

    // the reference trace with one state's activity marked absent, and that of the states inside it
    function markAbsent(trace: SemantifyrReportTrace, path: string): void {
        const { property } = trace.states[0].properties.find(({ self }) => {
            return self === path;
        })!;
        trace.absent.push({ self: path, property });
        for (const state of trace.states) {
            state.properties = state.properties.filter(({ self }) => {
                return !self.startsWith(path);
            });
        }
    }

    // the reference trace with an observed property of the given role added
    function withRole(
        role: string,
        change: (trace: SemantifyrReportTrace, property: string) => void
    ): Partial<Reference> {
        return withTrace((trace) => {
            const annotation = `semantifyr::sysml::traces::${role}`;
            const property = `test::${role}`;
            trace.properties.push({ property, annotations: [{ annotation }] });
            change(trace, property);
        });
    }

    function timed(): Partial<Reference> {
        return withTrace((trace) => {
            trace.steps[0].elapsed = 2;
            trace.steps[1].elapsed = "3/2";
        });
    }

    function errors(document: LangiumDocument): string[] {
        return [
            ...document.parseResult.parserErrors.map((error) => {
                return error.message;
            }),
            ...(document.diagnostics ?? [])
                .filter((diagnostic: Diagnostic) => {
                    return diagnostic.severity === 1;
                })
                .map((diagnostic) => {
                    return `${diagnostic.range.start.line + 1}: ${diagnostic.message}`;
                }),
        ];
    }

    async function build(
        text: string,
        name: string,
        validation: boolean
    ): Promise<LangiumDocument> {
        const document = shared.workspace.LangiumDocumentFactory.fromString(
            text,
            URI.file(path.join(modelsRoot, "etc", name))
        );
        shared.workspace.LangiumDocuments.addDocument(document);
        await shared.workspace.DocumentBuilder.build([document], <SysMLBuildOptions>{
            validation,
            standalone: false,
        });
        return document;
    }

    // the crossroads with a counting controller
    async function attributed(): Promise<{ model: Namespace; uris: URI[] }> {
        const text = (await fs.readFile(path.join(modelsRoot, "crossroads.sysml"), "utf-8"))
            .replace(
                "private import SI::s;",
                "private import SI::s;\nprivate import ScalarValues::Integer;"
            )
            .replace(
                "part def CentralController {",
                "part def CentralController {\n    attribute cycles : Integer := 0;\n    attribute doubled : Integer = 2 * cycles;"
            );
        const document = await build(text, "attributed.sysml", false);
        return { model: document.parseResult.value as Namespace, uris: [document.uri] };
    }

    // the errors SysIDE finds in a trace, after which the trace and its model leave the workspace
    async function validate(trace: string, uris: URI[]): Promise<string[]> {
        const document = await build(trace, "attributed.trace.sysml", true);
        const found = errors(document);
        for (const uri of [...uris, document.uri]) {
            shared.workspace.LangiumDocuments.deleteDocument(uri);
            shared.workspace.IndexManager.remove(uri);
        }
        return found;
    }

    beforeAll(async () => {
        ({ shared } = await setupServicesWithStdlib());
        const documents = await Promise.all(
            [
                path.resolve(currentDir, "..", "..", "..", "library", "Verification.sysml"),
                path.join(modelsRoot, "crossroads.sysml"),
            ].map((file) => {
                return shared.workspace.LangiumDocuments.getOrCreateDocument(URI.file(file));
            })
        );
        await shared.workspace.DocumentBuilder.build(documents, <SysMLBuildOptions>{
            validation: false,
            standalone: false,
        });
        model = documents[1].parseResult.value as Namespace;
        reference = {
            report: await read("crossroads-green.report.json"),
            nameMap: await read("crossroads-green.names.json"),
        };
    }, 180_000);

    it("generates the reference trace from the reference report", async () => {
        const expected = await fs.readFile(
            path.join(modelsRoot, "etc", "crossroads-green.trace.sysml"),
            "utf-8"
        );

        expect(generate()).toEqual(expected);
    });

    it("generates a trace that SysIDE validates against the model, its waits included", async () => {
        const document = shared.workspace.LangiumDocumentFactory.fromString(
            generate(timed()),
            URI.file(path.join(modelsRoot, "etc", "generated.trace.sysml"))
        );
        shared.workspace.LangiumDocuments.addDocument(document);
        await shared.workspace.DocumentBuilder.build([document], <SysMLBuildOptions>{
            validation: true,
            standalone: false,
        });

        expect(errors(document)).toEqual([]);
    }, 180_000);

    it("states a step's elapsed time as a wait before its firings, in the time unit the library states", () => {
        const trace = generate(timed());
        const report = timed().report!;
        report.trace!.constants.find((constant) => {
            return constant.value === "1 [s]";
        })!.value = "0.5 [s]";
        const halfTicks = generate({ report });

        expect(trace).toContain("first init then dwell1;");
        expect(trace).toContain("assert constraint { DurationOf(dwell1) == 2 [s] }");
        expect(trace).toContain("first dwell2 then step2;");
        expect(trace).toContain("assert constraint { DurationOf(dwell2) == (3 / 2) [s] }");
        expect(trace).not.toContain("dwell3");
        expect(halfTicks).toContain("assert constraint { DurationOf(dwell1) == 1 [s] }");
        expect(halfTicks).toContain("assert constraint { DurationOf(dwell2) == (3 / 4) [s] }");
    });

    it("takes the source of a transition without `first` from the closest previous state usage", async () => {
        const written = "transition first Yellow accept Toggle via control then Red;";
        const text = (
            await fs.readFile(path.join(modelsRoot, "crossroads.sysml"), "utf-8")
        ).replace(written, "accept Toggle via control then Red;");
        const uri = URI.file(path.join(modelsRoot, "etc", "shorthand.sysml"));
        const document = shared.workspace.LangiumDocumentFactory.fromString(text, uri);
        shared.workspace.LangiumDocuments.addDocument(document);
        await shared.workspace.DocumentBuilder.build([document], <SysMLBuildOptions>{
            validation: false,
            standalone: false,
        });
        const trace = mapSemantifyrTraceToSysML(document.parseResult.value as Namespace, {
            report: structuredClone(reference.report),
            nameMap: { ...reference.nameMap, modelHash: hashModelText(text) },
        });
        shared.workspace.LangiumDocuments.deleteDocument(uri);
        shared.workspace.IndexManager.remove(uri);

        expect(text).not.toContain(written);
        expect(trace).toEqual(generate());
    });

    it("names the firing of a named, guarded transition after it, in a trace SysIDE validates", async () => {
        const written = "transition first BothYellow accept after 1[s] do action {";
        const text = (await fs.readFile(path.join(modelsRoot, "crossroads.sysml"), "utf-8"))
            .replace(
                "private import SI::s;",
                "private import SI::s;\nprivate import ScalarValues::Integer;"
            )
            .replace(
                "part def CentralController {",
                "part def CentralController {\n    attribute cycles : Integer := 0;"
            )
            .replace(
                written,
                "transition toBothRed first BothYellow accept after 1[s] if cycles >= 0 do action {"
            );
        const modelUri = URI.file(path.join(modelsRoot, "etc", "guarded.sysml"));
        const traceUri = URI.file(path.join(modelsRoot, "etc", "guarded.trace.sysml"));
        const model = shared.workspace.LangiumDocumentFactory.fromString(text, modelUri);
        shared.workspace.LangiumDocuments.addDocument(model);
        await shared.workspace.DocumentBuilder.build([model], <SysMLBuildOptions>{
            validation: false,
            standalone: false,
        });
        const report = JSON.parse(
            JSON.stringify(reference.report)
                .replaceAll("Operating.transition1", "Operating.toBothRed")
                .replaceAll("Operating.transition2", "Operating.transition1")
        ) as SemantifyrReport;
        const trace = mapSemantifyrTraceToSysML(model.parseResult.value as Namespace, {
            report,
            nameMap: mapSysMLNamespaceToSemantifyr(model.parseResult.value as Namespace).nameMap,
        });
        const document = shared.workspace.LangiumDocumentFactory.fromString(trace, traceUri);
        shared.workspace.LangiumDocuments.addDocument(document);
        await shared.workspace.DocumentBuilder.build([document], <SysMLBuildOptions>{
            validation: true,
            standalone: false,
        });
        const found = errors(document);
        for (const uri of [modelUri, traceUri]) {
            shared.workspace.LangiumDocuments.deleteDocument(uri);
            shared.workspace.IndexManager.remove(uri);
        }

        expect(text).not.toContain(written);
        expect(trace).toContain("transition toBothRed1 [1] :> toBothRed");
        expect(found).toEqual([]);
    }, 180_000);

    it("traces a part through the ports and the behaviour it inherits, in a trace SysIDE validates", async () => {
        const declared = "part def TrafficLightController {";
        const text = (
            await fs.readFile(path.join(modelsRoot, "crossroads.sysml"), "utf-8")
        ).replace(
            declared,
            "part def TrafficLightController :> TrafficLight;\n\npart def TrafficLight {"
        );
        const modelUri = URI.file(path.join(modelsRoot, "etc", "inherited.sysml"));
        const traceUri = URI.file(path.join(modelsRoot, "etc", "inherited.trace.sysml"));
        const model = shared.workspace.LangiumDocumentFactory.fromString(text, modelUri);
        shared.workspace.LangiumDocuments.addDocument(model);
        await shared.workspace.DocumentBuilder.build([model], <SysMLBuildOptions>{
            validation: false,
            standalone: false,
        });
        const trace = mapSemantifyrTraceToSysML(model.parseResult.value as Namespace, {
            report: structuredClone(reference.report),
            nameMap: mapSysMLNamespaceToSemantifyr(model.parseResult.value as Namespace).nameMap,
        });
        const document = shared.workspace.LangiumDocumentFactory.fromString(trace, traceUri);
        shared.workspace.LangiumDocuments.addDocument(document);
        await shared.workspace.DocumentBuilder.build([document], <SysMLBuildOptions>{
            validation: true,
            standalone: false,
        });
        const found = errors(document);
        for (const uri of [modelUri, traceUri]) {
            shared.workspace.LangiumDocuments.deleteDocument(uri);
            shared.workspace.IndexManager.remove(uri);
        }

        expect(text).not.toContain(declared);
        expect(trace).toEqual(generate());
        expect(found).toEqual([]);
    }, 180_000);

    it("takes the verdict from the report", () => {
        const report = { ...structuredClone(reference.report), result: { verdict: "Passed" } };

        expect(generate()).toContain("return :>> verdict = VerdictKind::fail;");
        expect(generate({ report })).toContain("return :>> verdict = VerdictKind::pass;");
    });

    it("shows the state a part performs, not the first one it owns", async () => {
        const declared = "part def TrafficLightController {";
        const text = (
            await fs.readFile(path.join(modelsRoot, "crossroads.sysml"), "utf-8")
        ).replace(
            declared,
            `part def TrafficLight { state Standby { entry; then Dark; state Dark; } }\n\n${declared.replace("{", ":> TrafficLight {")}`
        );
        const uri = URI.file(path.join(modelsRoot, "etc", "standby.sysml"));
        const document = shared.workspace.LangiumDocumentFactory.fromString(text, uri);
        shared.workspace.LangiumDocuments.addDocument(document);
        await shared.workspace.DocumentBuilder.build([document], <SysMLBuildOptions>{
            validation: false,
            standalone: false,
        });
        const { report } = withTrace((trace) => {
            const { property } = trace.states[0].properties.find(({ self }) => {
                return self === "root.system.trafficLightA.Behaviour";
            })!;
            for (const state of trace.states) {
                for (const self of ["Standby", "Standby.Dark"]) {
                    state.properties.unshift({
                        self: `root.system.trafficLightA.${self}`,
                        property,
                        value: false,
                    });
                }
            }
        });
        const trace = mapSemantifyrTraceToSysML(document.parseResult.value as Namespace, {
            report,
            nameMap: mapSysMLNamespaceToSemantifyr(document.parseResult.value as Namespace).nameMap,
        });
        shared.workspace.LangiumDocuments.deleteDocument(uri);
        shared.workspace.IndexManager.remove(uri);

        expect(trace).toEqual(generate());
    });

    it("shows a new occurrence of an active state that is entered again", () => {
        const reentered = withTrace((trace) => {
            const entry = trace.transitions.find(({ annotations }) => {
                return annotations.some(({ annotation }) => {
                    return annotation === "semantifyr::sysml::traces::StateEntry";
                });
            })!.transition;
            trace.steps[0].calls.push({
                self: "root.system.trafficLightB.Behaviour.Normal.Yellow",
                transition: entry,
                arguments: {},
                calls: [],
            });
        });

        expect(generate().match(/state yellow\d/g)).toEqual(["state yellow1", "state yellow1"]);
        expect(generate(reentered).match(/state yellow\d/g)).toEqual([
            "state yellow1",
            "state yellow1",
            "state yellow2",
        ]);
    });

    it("joins the steps of the report until the library ends a step of the model", () => {
        const joined = withRole("StepEnd", (trace, property) => {
            trace.steps[0].elapsed = 1;
            trace.steps[1].elapsed = "1/2";
            trace.states.forEach((state, index) => {
                state.properties.push({ self: "root", property, value: index !== 1 });
            });
        });

        const trace = generate(joined);
        const slices = trace.match(/timeslice \w+/g);

        expect(slices).toHaveLength(reference.report.trace!.steps.length + 1);
        expect(slices!.slice(0, 3)).toEqual([
            "timeslice init",
            "timeslice dwell1",
            "timeslice step1",
        ]);
        expect(trace).toContain("DurationOf(dwell1) == (3 / 2) [s]");
        expect(trace.match(/event .*\d \[1\];/g)).toEqual(generate().match(/event .*\d \[1\];/g));
    });

    it("takes a step's duration from the library where it states one", () => {
        const stated = withRole("StepDuration", (trace, property) => {
            trace.steps[0].elapsed = 7;
            trace.states[1].properties.push({ self: "root", property, value: 4 });
        });

        expect(generate(stated)).toContain("DurationOf(dwell1) == 4 [s]");
    });

    it("shows the attributes after the initialization and then where they change, in a trace SysIDE validates", async () => {
        const { model, uris } = await attributed();
        const valued = withRole("AttributeValue", (trace, property) => {
            trace.states.forEach((state, index) => {
                state.properties.push(
                    { self: "root.system.controller.cycles", property, value: index === 0 ? 0 : 2 },
                    { self: "root.system.controller.doubled", property, value: null }
                );
            });
        });
        const trace = mapSemantifyrTraceToSysML(model, {
            report: valued.report,
            nameMap: mapSysMLNamespaceToSemantifyr(model).nameMap,
        });
        const found = await validate(trace, uris);

        expect(trace.match(/controller\.\w+ == \w+/g)).toEqual([
            "controller.cycles == 0",
            "controller.cycles == 2",
        ]);
        expect(found).toEqual([]);
    }, 180_000);

    it("leaves out an attribute and a state the report marks absent, and the firings of the state", async () => {
        const { model, uris } = await attributed();
        const { report } = withRole("AttributeValue", (trace, property) => {
            trace.absent.push({ self: "root.system.controller.cycles", property });
            markAbsent(trace, "root.system.trafficLightA.Behaviour");
        });
        const trace = mapSemantifyrTraceToSysML(model, {
            report,
            nameMap: mapSysMLNamespaceToSemantifyr(model).nameMap,
        });
        const found = await validate(trace, uris);

        expect(generate()).toContain("trafficLightA.Behaviour");
        expect(trace).not.toContain("trafficLightA");
        expect(trace).not.toContain("cycles");
        expect(trace).toContain("event controller.Behaviour.start [1];");
        expect(found).toEqual([]);
    }, 180_000);

    it("leaves out a firing and its sends where its source is marked absent", () => {
        const trace = generate(
            withTrace((trace) => {
                markAbsent(trace, "root.system.controller.Behaviour.Operating.BothYellow");
            })
        );

        expect(generate()).toContain("bothYellowToBothRed1");
        expect(trace).not.toMatch(/bothYellow/i);
        expect(trace).toContain("bothRedToTrafficOnA1");
    });

    it("passes over a role it does not know", () => {
        const unknown = withRole("Unheard", (trace, property) => {
            trace.constants.push({ self: "root.system.nothingHere", property, value: 3 });
        });

        expect(generate(unknown)).toEqual(generate());
    });

    it("refuses a name map of another model text", () => {
        const nameMap = { ...reference.nameMap, modelHash: "fnv1a64:0000000000000000" };

        expect(() => {
            return generate({ nameMap });
        }).toThrow(/^names\.json\.modelHash: /);
    });

    it("refuses a report of a case the name map does not hold", () => {
        const report = {
            ...structuredClone(reference.report),
            verificationCase: "semantifyr::sysml::model::NoSuchCase",
        };

        expect(() => {
            return generate({ report });
        }).toThrow(/^report\.json\.verificationCase: 'semantifyr::sysml::model::NoSuchCase' is no/);
    });

    it("refuses a step that does not start where the step before it ended", () => {
        const broken = withTrace((trace) => {
            trace.steps[1].source = 0;
        });

        expect(() => {
            return generate(broken);
        }).toThrow(/^report\.json\.trace\.steps\[1\]\.source: state 0, where/);
    });

    it("locates a malformed call of the trace", () => {
        const malformed = withTrace((trace) => {
            (trace.steps[1].calls[0] as unknown as Record<string, unknown>).self = 7;
        });

        expect(() => {
            return generate(malformed);
        }).toThrow("report.json.trace.steps[1].calls[0].self: expected a string");
    });

    it("locates a traced firing the states do not show", () => {
        const misplaced = withTrace((trace) => {
            trace.steps[0].calls.push({
                self: "root.system.trafficLightA.Behaviour.Normal.transition2",
                transition: "semantifyr::sysml::states::Transition::fire",
                arguments: {},
                calls: [],
            });
        });

        expect(() => {
            return generate(misplaced);
        }).toThrow(/^report\.json\.trace\.steps\[0\]\.calls\[\d+\]\.self: the source of /);
    });

    it("locates an instance path the name map does not know", () => {
        const unknown = withTrace((trace) => {
            trace.steps[0].calls.push({
                self: "root.system.nothingHere",
                transition: "semantifyr::sysml::states::Transition::fire",
                arguments: {},
                calls: [],
            });
        });

        expect(() => {
            return generate(unknown);
        }).toThrow(/'nothingHere' of 'root\.system\.nothingHere' is in no entry of the name map$/);
    });

    it("leaves out a traced call of a site it does not show", () => {
        const unshown = withTrace((trace) => {
            trace.steps[0].calls.push({
                self: "root.system.controller",
                transition: "semantifyr::sysml::parts::Part::havocInputEvents",
                arguments: {},
                calls: [],
            });
        });

        expect(generate(unshown)).toEqual(generate());
    });
});
