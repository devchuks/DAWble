/**
 * WAV encoder: 16-bit (with TPDF dither), 24-bit, or 32-bit float PCM (cross-check finding 24:
 * exports were 16-bit only, hard-clipped and undithered, so quiet fade-outs went grainy).
 */
export type WavFormat = "16" | "24" | "32f";

export const WAV_FORMATS: readonly { id: WavFormat; name: string }[] = [
  { id: "16", name: "16-bit (dithered)" },
  { id: "24", name: "24-bit" },
  { id: "32f", name: "32-bit float" },
];

/** A stereo file is 44 header bytes + frames × channels × bytes per sample. */
export function encodeWav(buffer: AudioBuffer, format: WavFormat = "16"): Blob {
  const channels = buffer.numberOfChannels;
  const frames = buffer.length;
  const bytesPer = format === "16" ? 2 : format === "24" ? 3 : 4;
  const dataBytes = frames * channels * bytesPer;
  const bytes = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(bytes);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  text(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, format === "32f" ? 3 : 1, true); // 3: IEEE float, 1: integer PCM
  v.setUint16(22, channels, true);
  v.setUint32(24, buffer.sampleRate, true);
  v.setUint32(28, buffer.sampleRate * channels * bytesPer, true);
  v.setUint16(32, channels * bytesPer, true);
  v.setUint16(34, bytesPer * 8, true);
  text(36, "data");
  v.setUint32(40, dataBytes, true);
  const data = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));
  let at = 44;
  // TPDF dither for 16-bit: the sum of two uniform random values of ±half a step each, added
  // before rounding, so quiet passages fade into faint noise instead of stepping (grain).
  const lsb = 1 / 32767;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const x = data[c]![i]!;
      if (format === "32f") {
        v.setFloat32(at, x, true);
      } else if (format === "24") {
        const s = Math.round(Math.max(-1, Math.min(1, x)) * 8388607);
        v.setUint8(at, s & 0xff);
        v.setUint8(at + 1, (s >> 8) & 0xff);
        v.setUint8(at + 2, (s >> 16) & 0xff);
      } else {
        const dithered = x + (Math.random() - Math.random()) * lsb;
        v.setInt16(at, Math.round(Math.max(-1, Math.min(1, dithered)) * 32767), true);
      }
      at += bytesPer;
    }
  }
  return new Blob([bytes], { type: "audio/wav" });
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
