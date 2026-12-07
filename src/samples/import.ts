/**
 * Turning a dropped or picked file into a project sample, and reading a sample's status for the
 * screen. Errors are shown in the hint bar with the reason (not audio, too big, silent...).
 */
import { useSyncExternalStore } from "react";
import type { NewSample } from "../../shared/commands";
import { SAMPLE_NAME_MAX } from "../../shared/schema";
import { SAMPLE_MAX_BYTES } from "../../shared/audioFile";
import { samples } from "./browser";
import { SampleError, type SampleStatus } from "./store";
import { announce } from "../ui/hint";

/** Drag-and-drop type for a sample already in the project (from the sound browser). */
export const SAMPLE_DRAG_TYPE = "application/x-dawble-sample";
/** Drag-and-drop type for a file in the sound browser that isn't in the project yet (its key). */
export const FILE_DRAG_TYPE = "application/x-dawble-file";

/** Files offered by the sound browser, by drag key (a drag can only carry text). */
const offered = new Map<string, File | FileSystemFileHandle>();
let nextKey = 0;
/** Starts dragging a browser file: it is imported only if it is dropped somewhere. */
export function offerFile(data: DataTransfer, file: File | FileSystemFileHandle) {
  const key = String(++nextKey);
  offered.set(key, file);
  if (offered.size > 50) offered.delete(offered.keys().next().value!);
  data.setData(FILE_DRAG_TYPE, key);
  data.effectAllowed = "copy";
}

/** Checks and stores a file; null (with the reason in the hint bar) when it can't be used. */
export async function importAudioFile(file: File): Promise<NewSample | null> {
  try {
    if (file.size > SAMPLE_MAX_BYTES) throw new SampleError("File over 10 MB");
    const imported = await samples.import(new Uint8Array(await file.arrayBuffer()));
    const name = file.name.slice(0, SAMPLE_NAME_MAX).trim() || "Sample";
    const ms = Math.max(1, Math.round((imported.audio.length / imported.audio.sampleRate) * 1000));
    return { id: imported.id, info: { name, bytes: imported.bytes, ms } };
  } catch (e) {
    announce({ text: `${file.name}: ${e instanceof SampleError ? e.message : "couldn't be read"}` });
    return null;
  }
}

/** The audio files in a drop (files dragged from the computer), in order. */
export const droppedFiles = (data: DataTransfer | null): File[] =>
  [...(data?.files ?? [])].filter((f) => f.type.startsWith("audio/") || /\.(wav|mp3|ogg|flac|aiff?)$/i.test(f.name));

/** A sample dragged from the sound browser, if this drag carries one. */
export function draggedSample(data: DataTransfer | null): NewSample | null {
  const raw = data?.getData(SAMPLE_DRAG_TYPE);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as NewSample;
  } catch {
    return null;
  }
}

/** Whether a drag carries something a sample drop target takes (checked while dragging, when the data can't be read yet). */
export const isSampleDrag = (data: DataTransfer | null) =>
  !!data && (data.types.includes(SAMPLE_DRAG_TYPE) || data.types.includes(FILE_DRAG_TYPE) || data.types.includes("Files"));

/**
 * Every sample a drop brings, ready to use: one from the project list, a sound browser file, or
 * files from the computer (imported first; any that can't be used are reported and skipped).
 */
export async function samplesFromDrop(data: DataTransfer | null): Promise<NewSample[]> {
  const listed = draggedSample(data);
  if (listed) return [listed];
  const key = data?.getData(FILE_DRAG_TYPE);
  const source = key ? offered.get(key) : undefined;
  let files = droppedFiles(data);
  if (source) {
    try {
      files = [source instanceof File ? source : await source.getFile()];
    } catch {
      announce({ text: `${source.name}: couldn't be read` });
      return [];
    }
  }
  const imported: NewSample[] = [];
  for (const [i, file] of files.entries()) {
    if (files.length > 1) announce({ text: `Importing ${i + 1} of ${files.length} · ${file.name}` });
    const sample = await importAudioFile(file);
    if (sample) imported.push(sample);
  }
  return imported;
}

/** A sample's status, re-rendering when it changes. */
export function useSampleStatus(id: string | null): SampleStatus | null {
  return useSyncExternalStore(
    (l) => samples.subscribe(l),
    () => (id ? samples.status(id) : null),
  );
}

/** Words for a status that needs saying; null when the sample is ready. */
export const statusText = (s: SampleStatus | null): string | null =>
  s === "missing" ? "Missing sample" : s === "downloading" ? "Downloading" : s === "uploading" ? "Uploading" : s === "failed" ? "Sample failed to load" : s === "unreadable" ? "This browser can't play this file" : null;
