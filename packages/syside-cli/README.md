# _SysIDE_ CLI

Standalone command-line interface for the _SysIDE_ language server.
Useful for parsing, validating, and compiling SysML v2 / KerML files
without a running editor.

See the top-level [README](../../README.md) for project context and
[`packages/syside-languageserver`](../syside-languageserver) for the
underlying language services.

## Checking the SysML v2 Validator's patterns

`check-patterns` checks the patterns of the [SysML v2 Validator](https://github.com/ftsrg/sysmlv2-validator) on SysML models with [Refinery](https://refinery.tools/)'s command line. Build it in a Refinery checkout with `./gradlew :refinery-generator-cli:installDist` and give `subprojects/generator-cli/build/install/refinery-generator-cli/bin/refinery-generator-cli` with `--refinery` or `REFINERY_CLI`.

`--pattern-file <path>` adds a pattern file of your own, read against the validator's metamodel; without `--pattern`, only the pattern files are checked. Its error patterns each take a message line, whose braces name the pattern's parameters:

```text
pred ownsPort(definition) <->
    PortUsage(port),
    Element::owner(port, definition).

% message: The part definition {definition} has no port.
error portlessPartDefinition(definition) <->
    PartDefinition(definition),
    !ownsPort(definition).
```

`pnpm test:refinery` checks the validator's example models; it needs `REFINERY_CLI` and stays out of `pnpm test`, since CI has no Refinery.
