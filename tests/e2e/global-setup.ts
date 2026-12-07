/**
 * Starts the dev server for the browser tests, and stops it afterwards, including the
 * processes it starts (Vite and the local Cloudflare runtime, workerd).
 *
 * The tests' server is their own: port 5175, with its projects saved in a temporary folder that
 * is emptied at the start of every run. Before 28 Nov the tests used your server (port 5174)
 * and left 800+ test projects in .wrangler, mixed in with yours.
 *
 * Playwright's own `webServer` option stops only the top process on Windows (`npm`), which left
 * Vite and workerd running after every run: they piled up, and the next run silently reused a
 * stale copy of the app (found 26 Nov). Stopping the whole process tree fixes that.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 5175;
const URL = `http://127.0.0.1:${PORT}`;
const STATE_ROOT = join(tmpdir(), "dawble-test-state");

/** A fresh, empty folder for this run's projects; earlier runs' folders are removed. */
function freshState(): string {
  mkdirSync(STATE_ROOT, { recursive: true });
  for (const old of readdirSync(STATE_ROOT)) {
    try {
      rmSync(join(STATE_ROOT, old), { recursive: true, force: true });
    } catch {
      /* still locked by a runtime that hasn't exited: removed on a later run */
    }
  }
  const dir = join(STATE_ROOT, String(Date.now()));
  mkdirSync(dir, { recursive: true });
  return dir;
}
const START_TIMEOUT_MS = 90_000;

async function responds(): Promise<boolean> {
  try {
    const res = await fetch(URL, { signal: AbortSignal.timeout(2_000) });
    return res.ok;
  } catch {
    return false;
  }
}

function stopTree(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" });
  else {
    try {
      process.kill(-child.pid, "SIGTERM"); // the whole process group (spawned detached)
    } catch {
      /* already gone */
    }
  }
}

export default async function globalSetup() {
  if (await responds()) return () => undefined; // a test server left from an interrupted run

  // --bypass-lock: Vite allows one dev server per project folder, and without this the tests'
  // server blocked yours from starting (28 Nov). They use different ports and storage, so both
  // can run at once.
  const child = spawn("npm", ["run", "dev", "--", "--bypass-lock"], {
    cwd: process.cwd(),
    env: { ...process.env, DAWBLE_PORT: String(PORT), DAWBLE_TEST_STATE: freshState() },
    shell: process.platform === "win32",
    detached: process.platform !== "win32",
    stdio: "ignore",
  });
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!(await responds())) {
    if (child.exitCode !== null) throw new Error(`dev server exited early (code ${child.exitCode})`);
    if (Date.now() > deadline) {
      stopTree(child);
      throw new Error(`dev server did not answer at ${URL} within ${START_TIMEOUT_MS / 1000} s`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return () => stopTree(child);
}
