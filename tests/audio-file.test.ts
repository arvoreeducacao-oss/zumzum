import { describe, expect, it } from "vitest";
import { audioTypeOf, opusDurationMs, soundOf } from "@/lib/audio-file";

const text = (value: string) => new TextEncoder().encode(value);

function oggPage(samples: bigint, body: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const page = new Uint8Array(27 + 1 + body.byteLength);
  page.set(text("OggS"), 0);
  new DataView(page.buffer).setBigInt64(6, samples, true);
  page[26] = 1;
  page[27] = body.byteLength;
  page.set(body, 28);
  return page;
}

describe("soundOf", () => {
  it.each([
    ["audio/ogg", text("OggS\u0000\u0002")],
    ["audio/mp4", text("\u0000\u0000\u0000\u001cftypM4A ")],
    ["audio/wav", text("RIFF\u0000\u0000\u0000\u0000WAVEfmt ")],
    ["audio/flac", text("fLaC\u0000")],
    ["audio/mpeg", text("ID3\u0004")],
    ["audio/mpeg", new Uint8Array([0xff, 0xfb, 0x90, 0x00])],
    ["audio/aac", new Uint8Array([0xff, 0xf1, 0x50, 0x80])],
    ["audio/webm", new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])],
  ])("reads %s from the first bytes", (mime, head) => {
    expect(soundOf(head)).toBe(mime);
  });

  it.each([[new Uint8Array()], [text("%PDF-1.7")], [new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], [text("RIFF\u0000\u0000\u0000\u0000WEBP")]])("refuses what is not a sound", (head) => {
    expect(soundOf(head)).toBeNull();
  });

  it("does not trust the name or the type the phone gave", async () => {
    expect(await audioTypeOf(new File([text("%PDF-1.7")], "voice.mp3", { type: "audio/mpeg" }))).toBeNull();
    expect(await audioTypeOf(new File([text("OggS")], "note.bin", { type: "application/octet-stream" }))).toBe("audio/ogg");
  });
});

describe("opusDurationMs", () => {
  const head = oggPage(0n, text("OpusHead\u0001\u0001"));

  it("reads the length from the last page", async () => {
    const file = new Blob([head, oggPage(48_000n, text("first")), oggPage(48_000n * 185n, text("last"))]);
    expect(await opusDurationMs(file)).toBe(185_000);
  });

  it("finds the last page at the end of a long file", async () => {
    const file = new Blob([head, new Uint8Array(200_000), oggPage(48_000n * 3_600n, text("last"))]);
    expect(await opusDurationMs(file)).toBe(3_600_000);
  });

  it.each([-1n, 0n, 48_000n * 90_000n])("says nothing when the position is %s", async (samples) => {
    expect(await opusDurationMs(new Blob([head, oggPage(samples, text("last"))]))).toBeNull();
  });

  it("does not take the name of a page inside the sound for a page", async () => {
    const inside = oggPage(48_000n * 999n, text("x")).slice(0, 20);
    expect(await opusDurationMs(new Blob([head, oggPage(48_000n * 5n, inside)]))).toBe(5_000);
  });

  it("says nothing when the file was cut in the middle of a page", async () => {
    expect(await opusDurationMs(new Blob([head, oggPage(48_000n, text("last")).slice(0, -2)]))).toBeNull();
  });

  it("says nothing about another kind of file", async () => {
    expect(await opusDurationMs(new Blob([text("ID3\u0004 OggS")]))).toBeNull();
  });
});
