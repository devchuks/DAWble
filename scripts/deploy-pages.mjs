// Deploys the pages.dev site (https://dawble.pages.dev) from dist/pages (`npm run build:pages` first).
// Cloudflare Pages serves the app; dist/pages/_worker.js passes /api/* and /parties/* (sync) to the
// `dawble` Worker through the service binding DAWBLE below, because the rooms' Durable Objects live
// in that Worker. Deploy the Worker first (`wrangler deploy`) so both run the same build.
// Runs Wrangler from a folder outside the project: inside it, Wrangler finds the Worker build's
// redirect file (.wrangler/deploy/config.json) and refuses to deploy Pages. See docs/05-server.md.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const out = resolve("dist/pages");
if (!existsSync(join(out, "_worker.js"))) throw new Error("dist/pages is not built: run npm run build:pages first");
const wrangler = resolve("node_modules/wrangler/bin/wrangler.js");
const dir = mkdtempSync(join(tmpdir(), "dawble-pages-"));
try {
  cpSync(out, join(dir, "out"), { recursive: true });
  const config = {
    name: "dawble",
    pages_build_output_dir: "./out",
    compatibility_date: "2026-11-20",
    services: [{ binding: "DAWBLE", service: "dawble" }],
  };
  writeFileSync(join(dir, "wrangler.json"), JSON.stringify(config, null, 2));
  execFileSync(process.execPath, [wrangler, "pages", "deploy", "--branch", "main"], { cwd: dir, stdio: "inherit", env: { ...process.env, CI: "1" } });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
