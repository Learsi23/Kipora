import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "examples/*/test/**/*.test.ts", "shop/agents/test/**/*.test.ts"],
    // Live tests call paid APIs: they only run with `pnpm test:live`.
    exclude: ["**/node_modules/**", "**/*.live.test.ts"],
  },
});
