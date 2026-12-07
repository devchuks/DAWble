import { defineConfig } from "vitest/config";

/**
 * Unit tests run in Node, separately from the dev server's Vite config (which loads the
 * Cloudflare plugin). Server tests that need the Workers runtime live in vitest.worker.config.ts.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["shared/**/*.test.ts", "src/**/*.test.ts", "tests/unit/**/*.test.ts"],
  },
});
