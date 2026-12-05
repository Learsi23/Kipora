import { defineConfig } from "vitest/config";

/** `pnpm test:live`: tests against real providers. They cost (a little) money. */
export default defineConfig({
  test: { include: ["packages/*/test/**/*.live.test.ts"], testTimeout: 120_000 },
});
