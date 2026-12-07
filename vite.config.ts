import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

// The Cloudflare plugin runs the Worker and its Durable Objects inside the dev server, so
// `npm run dev` serves the app, the API and sync together, as in production.
//
// The browser tests start their own server on another port with throwaway storage
// (tests/e2e/global-setup.ts), so they never write into your projects in .wrangler.
const testState = process.env.DAWBLE_TEST_STATE;
export default defineConfig({
  plugins: [react(), cloudflare(testState ? { persistState: { path: testState } } : undefined)],
  server: { host: "127.0.0.1", port: Number(process.env.DAWBLE_PORT ?? 5174), strictPort: true },
});
