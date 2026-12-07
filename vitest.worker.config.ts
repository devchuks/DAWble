import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

/**
 * Server tests run inside the real Workers runtime (Miniflare), with the Durable Object, its
 * SQLite storage, alarms and hibernating WebSockets (docs/07-testing.md, layer 2).
 */
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: { TOKEN_SECRET: "test-secret-not-for-production" } },
    }),
  ],
  test: {
    include: ["worker/**/*.test.ts"],
  },
});
