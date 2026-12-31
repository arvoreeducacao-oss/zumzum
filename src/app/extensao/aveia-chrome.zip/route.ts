import { readFile } from "node:fs/promises";
import { chromePackagePath, packageMissingResponse } from "@/lib/extension-packages";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  let bytes: Buffer;
  try {
    bytes = await readFile(chromePackagePath());
  } catch {
    return packageMissingResponse();
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/zip",
      "content-length": String(bytes.length),
      "content-disposition": 'attachment; filename="aveia-extensao-chrome.zip"',
      "cache-control": "no-store",
    },
  });
}
