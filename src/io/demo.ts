/**
 * The demo project's content: a project file bundled with the site (public/demo/). Its samples go
 * into this browser's sample store, as when a project file is opened.
 */
import { readBackup } from "./project";
import { samples } from "../samples/browser";

export const DEMO_FILE = "/demo/tasty.dawble";

export async function loadDemoContent(): Promise<Uint8Array> {
  const res = await fetch(DEMO_FILE);
  if (!res.ok) throw new Error(`The demo project could not be downloaded (HTTP ${res.status})`);
  const backup = readBackup(new Uint8Array(await res.arrayBuffer()));
  for (const data of backup.files) {
    try {
      await samples.import(data);
    } catch {
      /* a damaged sample file: the project still opens, and shows it as missing */
    }
  }
  return backup.update;
}
