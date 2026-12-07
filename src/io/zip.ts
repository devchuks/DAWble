/**
 * A minimal ZIP writer (stored, no compression): enough for stems and backups, which are mostly
 * audio that wouldn't compress anyway. Follows the PKWARE APPNOTE layout: a local header and
 * the data for each file, then the central directory and its end record. No library needed.
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (the ZIP and PNG checksum). */
export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  /** Path inside the zip, "/" separated. */
  readonly name: string;
  readonly data: Uint8Array;
}

/**
 * Builds a zip one entry at a time, keeping each entry's bytes as a separate part: stems are added
 * as each is encoded, and the file is a Blob of parts, never one big copy (cross-check finding 21).
 */
export class ZipWriter {
  private readonly enc = new TextEncoder();
  private readonly time: number;
  private readonly day: number;
  private readonly parts: Uint8Array[] = [];
  private readonly central: Uint8Array[] = [];
  private offset = 0;
  private count = 0;

  constructor(date = new Date()) {
    // MS-DOS time and date, as ZIP stores them.
    this.time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    this.day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  }

  add(e: ZipEntry) {
    const name = this.enc.encode(e.name);
    const crc = crc32(e.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, this.time, true);
    local.setUint16(12, this.day, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, e.data.length, true);
    local.setUint32(22, e.data.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    this.parts.push(new Uint8Array(local.buffer), name, e.data);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint16(10, 0, true);
    dir.setUint16(12, this.time, true);
    dir.setUint16(14, this.day, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, e.data.length, true);
    dir.setUint32(24, e.data.length, true);
    dir.setUint16(28, name.length, true);
    dir.setUint32(42, this.offset, true);
    this.central.push(new Uint8Array(dir.buffer), name);
    this.offset += 30 + name.length + e.data.length;
    this.count++;
  }

  /** Every part of the file, in order: for a Blob, or to join. */
  finish(): Uint8Array[] {
    const dirSize = this.central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.count, true);
    end.setUint16(10, this.count, true);
    end.setUint32(12, dirSize, true);
    end.setUint32(16, this.offset, true);
    return [...this.parts, ...this.central, new Uint8Array(end.buffer)];
  }
}

/** The zip file's bytes, in one array. */
export function zip(entries: readonly ZipEntry[], date = new Date()): Uint8Array {
  const w = new ZipWriter(date);
  for (const e of entries) w.add(e);
  const all = w.finish();
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A project file has a handful of entries: the project and its samples (at most a few hundred). */
export const ZIP_MAX_ENTRIES = 2000;

/**
 * The files in a zip DAWble wrote (stored entries only): what a project file is read back with.
 * It trusts nothing in the file (cross-check finding 25): every entry must lie inside the file,
 * entries may not overlap, each one's checksum must match, and there are at most
 * ZIP_MAX_ENTRIES. A damaged or crafted file is refused with a message instead of crashing the tab.
 */
export function unzip(bytes: Uint8Array): ZipEntry[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const damaged = () => new Error("damaged zip file");
  let end = bytes.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip file");
  const count = v.getUint16(end + 10, true);
  if (count > ZIP_MAX_ENTRIES) throw new Error("too many files in the zip");
  let at = v.getUint32(end + 16, true);
  const dec = new TextDecoder();
  const found: { name: string; crc: number; from: number; to: number; local: number }[] = [];
  const inside = (from: number, len: number) => from >= 0 && len >= 0 && from + len <= bytes.length;
  for (let i = 0; i < count; i++) {
    if (!inside(at, 46) || v.getUint32(at, true) !== 0x02014b50) throw damaged();
    const method = v.getUint16(at + 10, true);
    const crc = v.getUint32(at + 16, true);
    const size = v.getUint32(at + 20, true);
    const nameLen = v.getUint16(at + 28, true);
    const extra = v.getUint16(at + 30, true);
    const comment = v.getUint16(at + 32, true);
    const local = v.getUint32(at + 42, true);
    if (!inside(at + 46, nameLen) || !inside(local, 30) || v.getUint32(local, true) !== 0x04034b50) throw damaged();
    const name = dec.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    if (method !== 0) throw new Error("compressed zip entries aren't supported");
    const dataAt = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    if (!inside(dataAt, size)) throw damaged();
    found.push({ name, crc, from: dataAt, to: dataAt + size, local });
    at += 46 + nameLen + extra + comment;
  }
  // No two entries may share bytes (a crafted file could point many entries at one large region),
  // checked before anything is copied.
  const spans = found.map((f) => [f.local, f.to] as const).sort((a, b) => a[0] - b[0]);
  for (let k = 1; k < spans.length; k++) if (spans[k]![0] < spans[k - 1]![1]) throw damaged();
  return found.map((f) => {
    const data = bytes.subarray(f.from, f.to);
    if (crc32(data) !== f.crc) throw damaged();
    return { name: f.name, data: data.slice() };
  });
}
