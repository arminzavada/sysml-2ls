import { defineConfig } from "vitest/config";
import base from "./vitest.config.ts";

// apart from the default suite since CI has no Refinery; it fails when REFINERY_CLI is not given
export default defineConfig({
    ...base,
    test: {
        ...base.test,
        include: ["packages/syside-cli/src/**/*.refinery.ts"],
    },
});
