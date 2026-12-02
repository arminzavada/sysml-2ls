import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import chalk from "chalk";
import { CommandOptions } from "commander";
import type { ast, ElementMeta } from "syside-languageserver";
import {
    mapModel,
    metaclassOf,
    readMetamodel,
    readRefineryAttributes,
    readWhitelist,
    type MappingConfiguration,
} from "./refinery-mapping.js";
import {
    buildWorkspace,
    checkInputs,
    loadStandardLibrary,
    workspaceOf,
    writeOutput,
} from "./semantifyr-util.js";

declare const __dirname: string | undefined;

// the bundle has no import.meta.url but keeps the CommonJS __dirname, and the build copies the directory beside it
const validatorDirectory = path.join(
    ((): string => {
        try {
            return path.dirname(fileURLToPath(import.meta.url));
        } catch {
            return typeof __dirname === "string" ? __dirname : process.cwd();
        }
    })(),
    "sysmlv2-validator"
);

interface PatternDefinition {
    kind: string;
    name: string;
    text: string;
    message?: string;
}

interface Template {
    severity?: string;
    reference?: string;
    params: string[];
    template: string;
}

interface Validator {
    configuration: MappingConfiguration;
    metamodel: string;
    patterns: PatternDefinition[];
    templates: Record<string, Template | undefined>;
}

interface SourceLocation {
    file: string;
    line: number;
    column: number;
}

interface FindingElement {
    parameter: string;
    qualifiedName: string;
    location?: SourceLocation;
}

export interface PatternFinding {
    pattern: string;
    severity: string;
    message: string;
    elements: FindingElement[];
}

interface PatternReport {
    findings: PatternFinding[];
}

interface CheckPatternsOptions extends CommandOptions {
    output?: string;
    refinery?: string;
    workspace?: string;
    pattern: string[];
    patternFile: string[];
}

function readPatternDefinitions(text: string, file: string): PatternDefinition[] {
    const definitions: PatternDefinition[] = [];
    let lines: string[] = [];
    let start = 0;
    let message: string | undefined;
    for (const [index, raw] of text.split(/\r?\n/).entries()) {
        const declared = /^\s*%\s*message:\s*(.*\S)/.exec(raw);
        if (declared && lines.length === 0) {
            message = declared[1];
            continue;
        }
        const line = raw.split("%")[0].trimEnd();
        if (line.trim().length === 0) continue;
        const startsPattern = /^\s*(pred|error) /.test(line);
        if (lines.length === 0) {
            if (!startsPattern) {
                throw new Error(`${file}:${index + 1}: content outside a pattern definition`);
            }
            start = index + 1;
        } else if (startsPattern) {
            throw new Error(`${file}:${start}: a pattern starts before this one ends`);
        }
        lines.push(line);
        const joined = lines.join("\n").trim();
        if (!joined.endsWith(".")) continue;
        const header = /^(pred|error) ([^(]*)\(/.exec(joined);
        const name = header?.[2].trim();
        if (!header || !name) throw new Error(`${file}:${start}: invalid pattern header`);
        if (message !== undefined && header[1] !== "error") {
            throw new Error(`${file}:${start}: a message belongs to an error pattern`);
        }
        definitions.push({
            kind: header[1],
            name,
            text: joined,
            message,
        });
        lines = [];
        message = undefined;
    }
    if (lines.length > 0) throw new Error(`${file}:${start}: unterminated pattern definition`);
    return definitions;
}

function patternFile(files: string[], requested: string): string {
    const found =
        files.find((file) => {
            return file === requested;
        }) ??
        files.find((file) => {
            return path.parse(file).name === requested;
        });
    if (!found) {
        throw new Error(
            `Validation pattern ${requested} was not found in available files: ${files.join(", ")}`
        );
    }
    return found;
}

function mergePatterns(definitions: PatternDefinition[]): PatternDefinition[] {
    const merged = new Map<string, PatternDefinition>();
    for (const definition of definitions) {
        const existing = merged.get(definition.name);
        if (!existing) {
            merged.set(definition.name, definition);
        } else if (existing.text !== definition.text) {
            throw new Error(
                `Pattern name conflict for '${definition.name}' between differing definitions`
            );
        }
    }
    return Array.from(merged.values());
}

// a pattern file of one's own names the elements of a match in the message line above each error pattern
function templateOf(definition: PatternDefinition, file: string): Template {
    if (definition.message === undefined) {
        throw new Error(`${file}: the error pattern ${definition.name} has no "% message:" line`);
    }
    const params = (/^error [^(]*\(([^)]*)\)/.exec(definition.text)?.[1] ?? "")
        .split(",")
        .map((parameter) => {
            return parameter.trim().split(/\s+/).at(-1) ?? "";
        });
    for (const [, placeholder] of definition.message.matchAll(/\{(\w+)\}/g)) {
        if (!params.includes(placeholder)) {
            throw new Error(
                `${file}: the message of ${definition.name} names {${placeholder}}, which is no parameter`
            );
        }
    }
    return {
        severity: "Error",
        params,
        template: definition.message,
    };
}

export async function readValidator(
    patternNames: string[],
    patternFiles: string[]
): Promise<Validator> {
    const read = (file: string): Promise<string> => {
        return fsp.readFile(path.join(validatorDirectory, file), "utf-8");
    };
    const patternDirectory = "validation_patterns";
    const files = (await fsp.readdir(path.join(validatorDirectory, patternDirectory)))
        .filter((file) => {
            return /\.(pat|txt)$/i.test(file);
        })
        .sort();
    const selected =
        patternNames.length === 0 && patternFiles.length === 0
            ? files
            : patternNames.map((requested) => {
                  return patternFile(files, requested);
              });
    const definitions: PatternDefinition[] = [];
    for (const file of selected) {
        definitions.push(
            ...readPatternDefinitions(await read(path.join(patternDirectory, file)), file)
        );
    }
    const templates = JSON.parse(
        await read(path.join("scripts", "inconsistency_templates.json"))
    ) as Record<string, Template | undefined>;
    for (const file of patternFiles) {
        for (const definition of readPatternDefinitions(await fsp.readFile(file, "utf-8"), file)) {
            definitions.push(definition);
            if (definition.kind === "error") {
                templates[definition.name] = templateOf(definition, file);
            }
        }
    }
    const metamodel = await read(path.join("metamodels", "metamodel.txt"));
    return {
        configuration: {
            metamodel: readMetamodel(metamodel),
            whitelist: readWhitelist(await read(path.join("config", "Whitelist.txt"))),
            refineryAttributes: readRefineryAttributes(
                await read(path.join("config", "AdditionalRefineryAttributes.txt"))
            ),
        },
        metamodel,
        patterns: mergePatterns(definitions),
        templates,
    };
}

interface ProcessResult {
    exitCode: number | null;
    stdout: string;
    stderr: string;
}

function runRefinery(executable: string, problem: string): Promise<ProcessResult> {
    return new Promise((resolve, reject) => {
        const child = spawn(executable, ["check", "-k", "-"]);
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
            stdout += chunk;
        });
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
            stderr += chunk;
        });
        // a Refinery that exits before reading the problem reports why on its standard error
        child.stdin.on("error", () => {
            return;
        });
        child.on("error", reject);
        child.on("close", (exitCode) => {
            resolve({
                exitCode,
                stdout,
                stderr,
            });
        });
        child.stdin.end(problem);
    });
}

function inconsistencies(result: ProcessResult): string[] {
    const lines = result.stdout
        .split(/\r?\n/)
        .map((line) => {
            return line.trim();
        })
        .filter((line) => {
            return line.length > 0;
        });
    if (lines[0] === "Model is consistent") return [];
    if (lines[0] === "Inconsistencies found in model:") return lines.slice(1);
    throw new Error(
        `Refinery failed with exit code ${result.exitCode}:\n${result.stderr}${result.stdout}`
    );
}

function locationOf(element: ElementMeta): SourceLocation | undefined {
    const start = element.cst()?.range.start;
    if (!start) return undefined;
    return {
        file: element.document.uri.fsPath,
        line: start.line + 1,
        column: start.character + 1,
    };
}

function labelOf(element: ElementMeta): string {
    const name =
        element.declaredName ||
        element.name ||
        element.declaredShortName ||
        element.shortName ||
        "unnamed";
    return `${name} (${metaclassOf(element)})`;
}

function findingOf(
    pattern: string,
    elements: ElementMeta[],
    template: Template | undefined
): PatternFinding {
    if (!template) throw new Error(`No template interprets the pattern ${pattern}`);
    if (template.params.length !== elements.length) {
        throw new Error(
            `The template of ${pattern} expects ${template.params.length} elements, Refinery gave ${elements.length}`
        );
    }
    const values = new Map<string, string>([
        [
            "reference_suffix",
            template.reference
                ? ` Check recommendations regarding this in "${template.reference}".`
                : "",
        ],
    ]);
    template.params.forEach((parameter, index) => {
        values.set(parameter, labelOf(elements[index]));
    });
    const message = template.template
        .replace(/\{(\w+)\}/g, (placeholder: string, key: string) => {
            const value = values.get(key);
            if (value === undefined) {
                throw new Error(`The template of ${pattern} has no value for ${placeholder}`);
            }
            return value;
        })
        .trim();
    return {
        pattern,
        severity: template.severity ?? "error",
        message,
        elements: elements.map((element, index) => {
            return {
                parameter: template.params[index],
                qualifiedName: element.qualifiedName,
                location: locationOf(element),
            };
        }),
    };
}

function compareFindings(left: PatternFinding, right: PatternFinding): number {
    if (left.pattern !== right.pattern) return left.pattern < right.pattern ? -1 : 1;
    for (let index = 0; index < Math.min(left.elements.length, right.elements.length); index++) {
        const first = left.elements[index].location;
        const second = right.elements[index].location;
        const difference =
            (first?.file ?? "").localeCompare(second?.file ?? "") ||
            (first?.line ?? 0) - (second?.line ?? 0) ||
            (first?.column ?? 0) - (second?.column ?? 0);
        if (difference !== 0) return difference;
    }
    return 0;
}

export async function checkPatterns(
    roots: ast.Namespace[],
    validator: Validator,
    refinery: string
): Promise<PatternReport> {
    const mapped = mapModel(roots, validator.configuration);
    const problem =
        [
            validator.metamodel.trimEnd(),
            mapped.text.trimEnd(),
            "% Validation patterns",
            validator.patterns
                .map((pattern) => {
                    return pattern.text;
                })
                .join("\n\n"),
        ].join("\n\n") + "\n";
    const errorPatterns = new Set(
        validator.patterns
            .filter((pattern) => {
                return pattern.kind === "error";
            })
            .map((pattern) => {
                return pattern.name;
            })
    );

    const findings: PatternFinding[] = [];
    const unexpected: string[] = [];
    for (const line of new Set(inconsistencies(await runRefinery(refinery, problem)))) {
        const match = /^([\w:]+)\((.*)\):\s*\w+\.$/.exec(line);
        if (!match || !errorPatterns.has(match[1])) {
            unexpected.push(line);
            continue;
        }
        const elements = match[2].split(",").map((argument) => {
            const node = argument.trim().replace(/^'(.*)'$/, "$1");
            const element = mapped.nodes.get(node);
            if (!element) throw new Error(`Refinery reported the unknown node ${node}: ${line}`);
            return element;
        });
        findings.push(findingOf(match[1], elements, validator.templates[match[1]]));
    }
    if (unexpected.length > 0) {
        throw new Error(
            `Refinery found the mapped model inconsistent beyond the patterns:\n${unexpected.join("\n")}`
        );
    }
    return {
        findings: findings.sort(compareFindings),
    };
}

export const checkPatternsAction = async (
    stdlibPath: string,
    fileNames: string[],
    options: CheckPatternsOptions
): Promise<void> => {
    const { refinery } = options;
    if (!refinery) {
        console.error(
            chalk.red("Refinery's command line is not given: pass --refinery or set REFINERY_CLI.")
        );
        process.exit(1);
    }
    if (!fs.existsSync(refinery)) {
        console.error(chalk.red(`Refinery's command line ${refinery} doesn't exist.`));
        process.exit(1);
    }
    checkInputs(fileNames, path.resolve(stdlibPath), options.workspace);
    const validator = await readValidator(
        options.pattern,
        options.patternFile.map((file) => {
            return path.resolve(file);
        })
    );
    const services = await loadStandardLibrary(path.resolve(stdlibPath));
    const roots = await buildWorkspace(
        services,
        workspaceOf(fileNames[0], options.workspace),
        fileNames
    );
    const built = roots.filter((root): root is NonNullable<typeof root> => {
        return root !== undefined;
    });
    if (built.length < roots.length) process.exit(1);

    const report = await checkPatterns(built, validator, refinery);
    const json = JSON.stringify(report, undefined, 4) + "\n";
    if (options.output === undefined) {
        process.stdout.write(json);
    } else {
        await writeOutput(options.output, json);
    }
};
