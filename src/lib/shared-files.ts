const SHARE_READY_MESSAGE = "tools-app-share-ready";
const SHARED_EVENT = "toolsappshared";

type SharedPart = { kind: "text"; text: string } | { kind: "file"; name: string; mime: string } | { kind: "chunk"; base64: string } | { kind: "end" };

type ShareHost = EventTarget & { ReactNativeWebView?: { postMessage: (message: string) => void } };

type ShareListener = { largestBytes: number; arriving: () => void; arrived: (files: File[]) => void };

function decoded(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
}

export function receiveSharedFiles({ largestBytes, arriving, arrived }: ShareListener, host: ShareHost = window): (() => void) | null {
  const app = host.ReactNativeWebView;
  if (typeof app?.postMessage !== "function") return null;
  const files: { name: string; mime: string; size: number; pieces: Uint8Array<ArrayBuffer>[] }[] = [];
  const keepPiece = (base64: string) => {
    const file = files.at(-1);
    if (!file || file.size > largestBytes) return;
    const piece = decoded(base64);
    file.size += piece.byteLength;
    file.pieces.push(piece);
  };
  const hear = (event: Event) => {
    const part = (event as CustomEvent<SharedPart | undefined>).detail;
    arriving();
    if (part?.kind === "file") files.push({ name: part.name, mime: part.mime, size: 0, pieces: [] });
    else if (part?.kind === "chunk") keepPiece(part.base64);
    else if (part?.kind === "end") {
      stop();
      arrived(files.map(({ name, mime, pieces }) => new File(pieces, name, { type: mime })));
    }
  };
  const stop = () => host.removeEventListener(SHARED_EVENT, hear);
  host.addEventListener(SHARED_EVENT, hear);
  app.postMessage(JSON.stringify({ type: SHARE_READY_MESSAGE }));
  return stop;
}
