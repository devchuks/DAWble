// Gives `env` from "cloudflare:test" the same bindings as the Worker (see wrangler.jsonc).
import type { Env as WorkerEnv } from "./room";

declare global {
  namespace Cloudflare {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface Env extends WorkerEnv {}
  }
}

export {};
