import { describe, expect, it, vi } from "vitest";
import { receiveSharedFiles } from "@/lib/shared-files";

const LARGEST_BYTES = 20;

function phoneApp() {
  const host = Object.assign(new EventTarget(), { ReactNativeWebView: { postMessage: vi.fn<(message: string) => void>() } });
  const give = (detail: unknown) => host.dispatchEvent(new CustomEvent("toolsappshared", { detail }));
  return { host, give };
}

describe("receiveSharedFiles", () => {
  it("asks the app for what was shared and joins the pieces of each file", async () => {
    const { host, give } = phoneApp();
    const arriving = vi.fn();
    const arrived = vi.fn<(files: File[]) => void>();
    receiveSharedFiles({ largestBytes: LARGEST_BYTES, arriving, arrived }, host);
    expect(host.ReactNativeWebView.postMessage).toHaveBeenCalledExactlyOnceWith('{"type":"tools-app-share-ready"}');

    give({ kind: "file", name: "one.ogg", mime: "audio/ogg" });
    give({ kind: "chunk", base64: btoa("hello ") });
    give({ kind: "chunk", base64: btoa("world") });
    give({ kind: "file", name: "two.m4a", mime: "audio/mp4" });
    give({ kind: "chunk", base64: btoa("again") });
    expect(arriving).toHaveBeenCalled();
    expect(arrived).not.toHaveBeenCalled();

    give({ kind: "end" });
    const [files = []] = arrived.mock.calls[0] ?? [];
    expect(files.map(({ name, type }) => [name, type])).toEqual([
      ["one.ogg", "audio/ogg"],
      ["two.m4a", "audio/mp4"],
    ]);
    expect(await Promise.all(files.map((file) => file.text()))).toEqual(["hello world", "again"]);

    give({ kind: "end" });
    expect(arrived).toHaveBeenCalledOnce();
  });

  it("keeps no piece of a file after it passes the limit", () => {
    const { host, give } = phoneApp();
    const arrived = vi.fn<(files: File[]) => void>();
    receiveSharedFiles({ largestBytes: LARGEST_BYTES, arriving: vi.fn(), arrived }, host);
    give({ kind: "file", name: "big.ogg", mime: "audio/ogg" });
    for (let piece = 0; piece < 10; piece++) give({ kind: "chunk", base64: btoa("8 bytes!") });
    give({ kind: "file", name: "small.ogg", mime: "audio/ogg" });
    give({ kind: "chunk", base64: btoa("8 bytes!") });
    give({ kind: "end" });
    expect(arrived.mock.calls[0]?.[0].map(({ size }) => size)).toEqual([24, 8]);
  });

  it("does nothing outside the app", () => {
    expect(receiveSharedFiles({ largestBytes: LARGEST_BYTES, arriving: vi.fn(), arrived: vi.fn() }, new EventTarget())).toBeNull();
  });

  it("stops hearing when the page leaves", () => {
    const { host, give } = phoneApp();
    const arrived = vi.fn();
    receiveSharedFiles({ largestBytes: LARGEST_BYTES, arriving: vi.fn(), arrived }, host)?.();
    give({ kind: "end" });
    expect(arrived).not.toHaveBeenCalled();
  });
});
