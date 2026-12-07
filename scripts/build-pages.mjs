// Builds dist/pages for Cloudflare Pages from the app build in dist/client (run `npm run build` first):
// - the app's files, as built (the security headers in _headers apply to them);
// - _routes.json: only /api/* and /parties/* run _worker.js; everything else is a static file
//   (unknown paths get index.html, Pages' single-page-app default);
// - the demo project file (15 MB) is left out: Pages' upload stalled on it from this computer on
//   7 Dec 2026, so _worker.js fetches it from the `dawble` Worker, which serves the same build;
// - _worker.js: passes those requests, WebSocket upgrades included, to the `dawble` Worker
//   (binding DAWBLE, set in scripts/deploy-pages.mjs). The Worker sees the pages.dev address and origin,
//   so its same-origin checks pass unchanged.
import { cpSync, existsSync, rmSync, writeFileSync } from "node:fs";

const DEMO = "/demo/tasty.dawble";

const from = "dist/client";
const to = "dist/pages";
if (!existsSync(`${from}/index.html`)) throw new Error("dist/client has no build: run npm run build first");
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
// Files the Worker build keeps out of its assets stay out here too.
for (const name of [".assetsignore", "wrangler.json", ".dev.vars"]) rmSync(`${to}/${name}`, { force: true });
rmSync(`${to}${DEMO}`, { force: true });
writeFileSync(`${to}/_routes.json`, JSON.stringify({ version: 1, include: ["/api/*", "/parties/*", DEMO], exclude: [] }, null, 2));
writeFileSync(
  `${to}/_worker.js`,
  `export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/") || pathname.startsWith("/parties/") || pathname === ${JSON.stringify("/demo/tasty.dawble")}) return env.DAWBLE.fetch(request);
    return env.ASSETS.fetch(request);
  },
};
`,
);
console.log(`built ${to}`);
