import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  extensionOrigin,
  primaryPublicUrl,
  publicBaseUrl,
  publicBaseUrlFromHeaders,
  publicOrigins,
  publicUrlAliases,
} from "../src/lib/config";
import { defaultAddonId, publicOrigin } from "../src/lib/extension-packages";

const env = {
  AVEIA_PUBLIC_URL: "https://new.example.com",
  AVEIA_PUBLIC_ALIASES: "https://old.example.dev, https://old.example.dev/, http://insecure.example, not a url, https://user:pw@evil.example",
  AVEIA_EXTENSION_ORIGIN: "https://old.example.dev",
};

function requestFor(host: string): Request {
  return new Request(`http://10.0.0.1:3000/api/mcp`, { headers: { host } });
}

describe("public address aliases", () => {
  it("keeps only https aliases without credentials, once each", () => {
    expect(publicUrlAliases(env)).toEqual(["https://old.example.dev"]);
    expect(publicUrlAliases({})).toEqual([]);
  });

  it("lists the primary address first, then the aliases", () => {
    expect(publicOrigins(env)).toEqual(["https://new.example.com", "https://old.example.dev"]);
    expect(publicOrigins({})).toEqual([]);
  });

  it("answers an alias host with that host", () => {
    expect(publicBaseUrl(requestFor("old.example.dev"), env)).toBe("https://old.example.dev");
    expect(publicBaseUrl(requestFor("OLD.example.dev"), env)).toBe("https://old.example.dev");
    expect(publicBaseUrl(requestFor("old.example.dev:443"), env)).toBe("https://old.example.dev");
  });

  it("answers any other host with the primary address", () => {
    expect(publicBaseUrl(requestFor("new.example.com"), env)).toBe("https://new.example.com");
    expect(publicBaseUrl(requestFor("evil.example"), env)).toBe("https://new.example.com");
    expect(publicBaseUrl(requestFor("insecure.example"), env)).toBe("https://new.example.com");
    expect(publicBaseUrlFromHeaders(new Headers({ host: "old.example.dev, evil.example" }), "http://localhost:3000", { AVEIA_PUBLIC_URL: env.AVEIA_PUBLIC_URL })).toBe(
      "https://new.example.com",
    );
  });

  it("shows the primary address even on an alias host", () => {
    expect(primaryPublicUrl(requestFor("old.example.dev"), env)).toBe("https://new.example.com");
  });

  it("packs the extension for the extension origin when set", () => {
    expect(extensionOrigin(env)).toBe("https://old.example.dev");
    expect(extensionOrigin({ AVEIA_PUBLIC_URL: "https://new.example.com/" })).toBe("https://new.example.com");
    expect(extensionOrigin({ AVEIA_EXTENSION_ORIGIN: "http://old.example.dev" })).toBe("");
    expect(publicOrigin(env)).toBe("https://old.example.dev");
    expect(defaultAddonId(env)).toBe("aveia@old.example.dev");
    expect(defaultAddonId({ AVEIA_PUBLIC_URL: "https://new.example.com" })).toBe("aveia@new.example.com");
  });
});

describe("MCP origin check with aliases", () => {
  it("refuses a browser origin outside the public addresses", async () => {
    vi.stubEnv("AVEIA_PUBLIC_URL", env.AVEIA_PUBLIC_URL);
    vi.stubEnv("AVEIA_PUBLIC_ALIASES", env.AVEIA_PUBLIC_ALIASES);
    const { handleMcpPost } = await import("../src/lib/mcp/http");
    const response = await handleMcpPost(new Request("http://10.0.0.1:3000/api/mcp", { method: "POST", headers: { origin: "https://evil.example" }, body: "{}" }));
    expect(response.status).toBe(403);
    vi.unstubAllEnvs();
  });
});

const MEETING_LINK_BUILDERS = /\}\/n\/\$\{|toAppMeetingItem\(|buildAppNoteView\(|handleCaptionBatch\(|ToolContext = /;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe("meeting links", () => {
  it("leave with the primary address, not the host the app called", () => {
    const root = path.resolve(__dirname, "..", "src");
    const offenders = sourceFiles(root)
      .filter((file) => {
        const text = readFileSync(file, "utf8");
        return MEETING_LINK_BUILDERS.test(text) && /\bpublicBaseUrl\(/.test(text);
      })
      .map((file) => path.relative(root, file));
    expect(offenders).toEqual([]);
  });
});
