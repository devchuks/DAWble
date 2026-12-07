/**
 * Standard MIDI Files (SMF), written and read by hand (no library): export a pattern or the song
 * with one track per channel, and import a file's tracks as channels.
 *
 * Writing: format 1, 960 ticks per beat (DAWble's own resolution, so no rounding), a first track
 * with the tempo, then one named track per channel. Reading: formats 0 and 1, any resolution,
 * running status, note-on with velocity 0 as note-off.
 */

export interface MidiNote {
  readonly tick: number;
  readonly len: number;
  readonly pitch: number;
  readonly vel: number;
  /** The MIDI channel it was read from, 0–15 (9 is General MIDI drums). */
  readonly channel?: number;
}
export interface MidiTrack {
  readonly name: string;
  readonly notes: readonly MidiNote[];
  /** Written on MIDI channel 10, General MIDI's drums. */
  readonly drums?: boolean;
}

/**
 * The MIDI channel for each written track: drum tracks on channel 10 (index 9), the others on
 * 1–9 and 11–16 in turn, never 10 (cross-check finding 23: the 10th track used to land on drums).
 */
export function midiChannels(tracks: readonly { drums?: boolean }[]): number[] {
  const melodic = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
  let next = 0;
  return tracks.map((t) => (t.drums ? 9 : melodic[next++ % melodic.length]!));
}
export interface MidiFile {
  /** Ticks per beat in the file. */
  readonly ppq: number;
  /** The first tempo in the file, if any. */
  readonly bpm: number | null;
  readonly tracks: readonly MidiTrack[];
}

/** A variable-length quantity: 7 bits per byte, high bit set on all but the last. */
export function vlq(n: number): number[] {
  const out = [n & 0x7f];
  for (n >>>= 7; n > 0; n >>>= 7) out.unshift((n & 0x7f) | 0x80);
  return out;
}

const chunk = (type: string, body: number[]) => [
  ...[...type].map((c) => c.charCodeAt(0)),
  (body.length >>> 24) & 0xff,
  (body.length >>> 16) & 0xff,
  (body.length >>> 8) & 0xff,
  body.length & 0xff,
  ...body,
];

const END_OF_TRACK = [0x00, 0xff, 0x2f, 0x00];

/** A whole file. Each track's notes play on their own MIDI channel (see midiChannels). */
export function writeMidi(tracks: readonly MidiTrack[], bpm: number, ppq = 960): Uint8Array {
  const enc = new TextEncoder();
  const usPerBeat = Math.round(60_000_000 / bpm);
  const tempo = [0x00, 0xff, 0x51, 0x03, (usPerBeat >> 16) & 0xff, (usPerBeat >> 8) & 0xff, usPerBeat & 0xff, ...END_OF_TRACK];
  const channels = midiChannels(tracks);
  const bodies = tracks.map((t, i) => {
    const ch = channels[i]!;
    const events: { tick: number; bytes: number[]; off: boolean }[] = [];
    for (const n of t.notes) {
      events.push({ tick: n.tick, bytes: [0x90 | ch, n.pitch, Math.max(1, Math.min(127, n.vel))], off: false });
      events.push({ tick: n.tick + n.len, bytes: [0x80 | ch, n.pitch, 0], off: true });
    }
    // Offs before ons at the same tick, so a repeated note isn't cut by its own end.
    events.sort((a, b) => a.tick - b.tick || Number(b.off) - Number(a.off));
    const name = [...enc.encode(t.name)];
    const body = [0x00, 0xff, 0x03, ...vlq(name.length), ...name];
    let last = 0;
    for (const e of events) {
      body.push(...vlq(e.tick - last), ...e.bytes);
      last = e.tick;
    }
    body.push(...END_OF_TRACK);
    return body;
  });
  // Format 1, the track count (tempo track included), ticks per beat: 16 bits each.
  const n = tracks.length + 1;
  const header = [0x00, 0x01, (n >> 8) & 0xff, n & 0xff, (ppq >> 8) & 0xff, ppq & 0xff];
  return new Uint8Array([...chunk("MThd", header), ...chunk("MTrk", tempo), ...bodies.flatMap((b) => chunk("MTrk", b))]);
}

/** Reads a MIDI file's notes per track. Throws on something that isn't one. */
export function readMidi(bytes: Uint8Array): MidiFile {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 14 || tag(0) !== "MThd") throw new Error("not a MIDI file");
  const headerLen = v.getUint32(4);
  const division = v.getUint16(12);
  if (division & 0x8000) throw new Error("SMPTE-timed MIDI files aren't supported");
  const ppq = division;
  let at = 8 + headerLen;
  let bpm: number | null = null;
  const tracks: MidiTrack[] = [];
  const dec = new TextDecoder();
  while (at + 8 <= bytes.length) {
    const type = tag(at);
    const len = v.getUint32(at + 4);
    const end = Math.min(bytes.length, at + 8 + len);
    let p = at + 8;
    at = end;
    if (type !== "MTrk") continue;
    const readVlq = () => {
      let n = 0;
      for (let i = 0; i < 4 && p < end; i++) {
        const b = bytes[p++]!;
        n = (n << 7) | (b & 0x7f);
        if (!(b & 0x80)) break;
      }
      return n;
    };
    let tick = 0;
    let status = 0;
    let name = "";
    const open = new Map<number, { tick: number; vel: number }[]>();
    const notes: MidiNote[] = [];
    while (p < end) {
      tick += readVlq();
      let b = bytes[p]!;
      if (b & 0x80) p++;
      else b = status; // running status
      if (b === 0xff) {
        const meta = bytes[p++]!;
        const mlen = readVlq();
        if (meta === 0x03 && !name) name = dec.decode(bytes.subarray(p, p + mlen));
        if (meta === 0x51 && bpm === null && mlen === 3) bpm = 60_000_000 / ((bytes[p]! << 16) | (bytes[p + 1]! << 8) | bytes[p + 2]!);
        p += mlen;
        continue;
      }
      if (b === 0xf0 || b === 0xf7) {
        p += readVlq();
        continue;
      }
      status = b;
      const kind = b & 0xf0;
      const d1 = bytes[p++]!;
      const d2 = kind === 0xc0 || kind === 0xd0 ? 0 : bytes[p++]!;
      const key = ((b & 0x0f) << 8) | d1;
      if (kind === 0x90 && d2 > 0) open.set(key, [...(open.get(key) ?? []), { tick, vel: d2 }]);
      else if (kind === 0x80 || (kind === 0x90 && d2 === 0)) {
        const started = open.get(key)?.shift();
        if (started) notes.push({ tick: started.tick, len: Math.max(1, tick - started.tick), pitch: d1, vel: started.vel, channel: b & 0x0f });
      }
    }
    // Notes still on when the track ends (no note-off) last to its end, instead of being lost.
    for (const [key, starts] of open)
      for (const started of starts) notes.push({ tick: started.tick, len: Math.max(1, tick - started.tick), pitch: key & 0xff, vel: started.vel, channel: key >> 8 });
    if (notes.length) tracks.push({ name, notes: notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch) });
  }
  return { ppq, bpm, tracks };
}
