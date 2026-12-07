/**
 * Audio files DAWble accepts as samples, checked by their first bytes (not their name), by the
 * browser before uploading and by the server before storing. See docs/05-server.md#samples.
 */

/** Largest sample file: about a minute of 44.1 kHz stereo WAV. */
export const SAMPLE_MAX_BYTES = 10 * 1024 * 1024;
/** Total sample storage per project. */
export const ROOM_SAMPLE_BYTES = 100 * 1024 * 1024;
/** A sample's id: the SHA-256 of its bytes, in hex. The same file always has the same id. */
export const SAMPLE_ID = /^[0-9a-f]{64}$/;
export const isSampleId = (v: unknown): v is string => typeof v === "string" && SAMPLE_ID.test(v);

const ascii = (b: Uint8Array, at: number, text: string) =>
  [...text].every((c, i) => b[at + i] === c.charCodeAt(0));

/** "wav", "mp3", "ogg", "flac" or "aiff" if the bytes start like one; otherwise null. */
export function audioKind(b: Uint8Array): "wav" | "mp3" | "ogg" | "flac" | "aiff" | null {
  if (b.length < 12) return null;
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WAVE")) return "wav";
  if (ascii(b, 0, "FORM") && (ascii(b, 8, "AIFF") || ascii(b, 8, "AIFC"))) return "aiff";
  if (ascii(b, 0, "OggS")) return "ogg";
  if (ascii(b, 0, "fLaC")) return "flac";
  if (ascii(b, 0, "ID3") || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)) return "mp3";
  return null;
}

/** Hex SHA-256 of some bytes (crypto.subtle where available; lib0's on plain-http pages). */
export async function sampleId(bytes: Uint8Array): Promise<string> {
  let digest: Uint8Array;
  if (typeof crypto !== "undefined" && crypto.subtle) digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice()));
  else {
    const { digest: sha256 } = await import("lib0/hash/sha256");
    digest = sha256(bytes);
  }
  return [...digest].map((x) => x.toString(16).padStart(2, "0")).join("");
}
