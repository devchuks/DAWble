/**
 * DAWble's project file (`.dawble`; older ones are `.dawble.zip`): a zip with the project, a
 * readable copy and its samples (src/io/project.ts backupZip). Opening one makes a new shared
 * project with its samples, from the start page, the studio's menu, or a file dropped on the window.
 */
import { createRoom } from "../collab/session";
import { readBackup, RESTORED_KEY } from "./project";
import { samples } from "../samples/browser";

/** A file DAWble opens as a project (by name; the contents are checked when read). */
export const isProjectFile = (name: string) => /\.dawble(\.zip)?$/i.test(name);

/** What the file pickers accept. */
export const PROJECT_FILE_ACCEPT = ".dawble,.zip,application/zip";

/** Opens a project file as a new shared project and returns its room id. Throws with a reason. */
export async function openProjectFile(file: File): Promise<string> {
  const backup = readBackup(new Uint8Array(await file.arrayBuffer()));
  const ids: string[] = [];
  for (const data of backup.files) {
    try {
      ids.push((await samples.import(data)).id);
    } catch {
      /* a damaged sample file: the project still opens, and shows it as missing */
    }
  }
  const { roomId } = await createRoom(backup.update);
  try {
    sessionStorage.setItem(`${RESTORED_KEY}${roomId}`, JSON.stringify(ids));
  } catch {
    /* storage unavailable: the samples stay on this device only */
  }
  return roomId;
}
