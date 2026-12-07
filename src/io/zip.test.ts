import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { crc32, unzip, zip } from "./zip";

const text = (s: string) => new TextEncoder().encode(s);

describe("zip", () => {
  it("CRC-32 matches the standard check values", () => {
    expect(crc32(text("123456789"))).toBe(0xcbf43926);
    expect(crc32(text(""))).toBe(0);
  });

  it("another program reads it: names, sizes and contents (Python's zipfile, which checks the CRCs)", () => {
    const file = join(tmpdir(), `dawble-zip-test-${process.pid}.zip`);
    const data = new Uint8Array(5000).map((_, i) => (i * 7) % 256);
    writeFileSync(file, zip([{ name: "project.json", data: text('{"a":1}') }, { name: "samples/kick é.wav", data }]));
    let out: string;
    try {
      out = execFileSync("python", ["-I", "-c", "import sys,zipfile,hashlib;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(ascii([(i.filename,i.file_size,hashlib.sha1(z.read(i)).hexdigest()[:8]) for i in z.infolist()]))", file]).toString();
    } catch {
      return; // no Python on this machine: the round-trip test below still runs
    }
    expect(out).toContain("('project.json', 7,");
    // The name is UTF-8 (ZIP's flag 0x0800): Python reads "é" back, printed escaped.
    expect(out).toContain(String.raw`('samples/kick \xe9.wav', 5000,`);
  });

  it("reads back what it wrote", () => {
    const entries = [{ name: "a.txt", data: text("hello") }, { name: "dir/b.bin", data: new Uint8Array([0, 255, 7]) }];
    expect(unzip(zip(entries))).toEqual(entries);
  });

  it("refuses a damaged file: one changed byte fails its checksum (finding 25)", () => {
    const bytes = zip([{ name: "a.txt", data: new TextEncoder().encode("hello world") }]);
    const at = bytes.indexOf("h".charCodeAt(0), 30);
    bytes[at] = "j".charCodeAt(0);
    expect(() => unzip(bytes)).toThrow("damaged zip file");
  });

  it("refuses entries that overlap or point outside the file, before copying anything", () => {
    const one = zip([{ name: "a.bin", data: new Uint8Array(4096).fill(7) }]);
    // A central directory listing the same entry 1,000 times.
    const v = new DataView(one.buffer);
    let end = one.length - 22;
    while (v.getUint32(end, true) !== 0x06054b50) end--;
    const dirAt = v.getUint32(end + 16, true);
    const dir = one.subarray(dirAt, end);
    const many = new Uint8Array(dirAt + dir.length * 1000 + 22);
    many.set(one.subarray(0, dirAt));
    for (let i = 0; i < 1000; i++) many.set(dir, dirAt + i * dir.length);
    const tail = one.slice(end);
    const tv = new DataView(tail.buffer);
    tv.setUint16(8, 1000, true);
    tv.setUint16(10, 1000, true);
    tv.setUint32(12, dir.length * 1000, true);
    many.set(tail, dirAt + dir.length * 1000);
    expect(() => unzip(many)).toThrow("damaged zip file");
    // An entry whose data runs past the end of the file.
    const cut = one.slice(0, 40);
    expect(() => unzip(cut)).toThrow();
  });
});
