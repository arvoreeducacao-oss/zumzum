import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { firefoxAddonId, publicOrigin } from "../src/lib/extension-packages";
import { compareVersions, firefoxUpdateManifest, pickLatestApproved, signStoreToken } from "../src/lib/firefox-package";

describe("firefox package from the store", () => {
  it("signs a short lived HS256 token the store can verify", () => {
    const token = signStoreToken("user:1:2", "segredo-de-teste", 1000, "abc");
    const [header = "", payload = "", signature = ""] = token.split(".");
    expect(JSON.parse(Buffer.from(payload, "base64url").toString())).toEqual({ iss: "user:1:2", jti: "abc", iat: 1000, exp: 1060 });
    expect(signature).toBe(createHmac("sha256", "segredo-de-teste").update(`${header}.${payload}`).digest("base64url"));
  });

  it("orders versions by number, not by text", () => {
    expect(compareVersions("2.0.10", "2.0.9")).toBeGreaterThan(0);
    expect(compareVersions("2.1", "2.1.0")).toBe(0);
  });

  it("picks the newest approved file hosted by the store", () => {
    const url = "https://addons.mozilla.org/firefox/downloads/file/1/a.xpi";
    expect(
      pickLatestApproved([
        { version: "2.0.0", file: { status: "public", url } },
        { version: "2.0.2", file: { status: "unreviewed", url } },
        { version: "2.0.1", file: { status: "public", url: url.replace("/1/", "/2/") } },
        { version: "9.0.0", file: { status: "public", url: "https://outro.example/a.xpi" } },
      ]),
    ).toEqual({ version: "2.0.1", url: url.replace("/1/", "/2/") });
    expect(pickLatestApproved([{ version: "1.0.0", file: null }])).toBeNull();
  });

  it("announces only the package the store signed, with its version, link and hash", () => {
    const bytes = Buffer.from("PK assinado");
    expect(firefoxUpdateManifest("meet-captions@northwind.example", "https://aveia.example", { bytes, version: "4.1.0", source: "store" })).toEqual({
      addons: {
        "meet-captions@northwind.example": {
          updates: [
            {
              version: "4.1.0",
              update_link: "https://aveia.example/extensao/aveia-firefox.xpi",
              update_hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
            },
          ],
        },
      },
    });
  });

  it("announces no update when the package served is not signed by the store", () => {
    const empty = { addons: { "meet-captions@northwind.example": { updates: [] } } };
    expect(firefoxUpdateManifest("meet-captions@northwind.example", "https://aveia.example", { bytes: Buffer.from("PK"), version: null, source: "bundled" })).toEqual(empty);
    expect(firefoxUpdateManifest("meet-captions@northwind.example", "https://aveia.example", null)).toEqual(empty);
  });

  it("uses the store's add-on ID when configured and aveia@<host> otherwise", () => {
    expect(firefoxAddonId({ AMO_ADDON_ID: " meet-captions@northwind.example ", AVEIA_PUBLIC_URL: "https://aveia.example" })).toBe("meet-captions@northwind.example");
    expect(firefoxAddonId({ AVEIA_PUBLIC_URL: "https://aveia.example/x" })).toBe("aveia@aveia.example");
    expect(firefoxAddonId({})).toBe("");
  });

  it("links updates only to an https public address", () => {
    expect(publicOrigin({ AVEIA_PUBLIC_URL: "https://aveia.example/qualquer" })).toBe("https://aveia.example");
    expect(publicOrigin({ AVEIA_PUBLIC_URL: "http://aveia.example" })).toBe("");
    expect(publicOrigin({})).toBe("");
  });
});
