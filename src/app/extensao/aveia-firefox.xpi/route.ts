import { packageMissingResponse } from "@/lib/extension-packages";
import { currentFirefoxPackage } from "@/lib/firefox-package";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const firefoxPackage = await currentFirefoxPackage();
  if (!firefoxPackage) return packageMissingResponse();
  return new Response(new Uint8Array(firefoxPackage.bytes), {
    headers: {
      "content-type": "application/x-xpinstall",
      "content-length": String(firefoxPackage.bytes.length),
      "cache-control": "no-store",
      "x-aveia-extension-version": firefoxPackage.version ?? "bundled",
      "x-aveia-extension-source": firefoxPackage.source,
    },
  });
}
