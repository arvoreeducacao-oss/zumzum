import { describe, expect, it } from "vitest";
import { OAUTH_PUBLIC_PATHS } from "@/lib/oauth/metadata";
import {
  isSafeExtPath,
  isSafeGuardPath,
  isSafeMcpPath,
  isSafeOAuthPath,
  isSafePublicExtensionPath,
  withoutForgeableHeaders,
} from "../scripts/lib/ext-guard-rules.mjs";

describe("ext guard", () => {
  it("lets the extension routes through", () => {
    expect(isSafeExtPath("/api/ext/me")).toBe(true);
    expect(isSafeExtPath("/api/ext/captions?x=1")).toBe(true);
  });

  it("lets the desktop app routes through, including versioned asset names", () => {
    expect(isSafeExtPath("/api/app/me")).toBe(true);
    expect(isSafeExtPath("/api/app/captions")).toBe(true);
    expect(isSafeExtPath("/api/app/update/darwin/aarch64/0.1.0")).toBe(true);
    expect(isSafeExtPath("/api/app/asset/0.1.0/Aveia_0.1.0_aarch64.dmg")).toBe(true);
    expect(isSafeExtPath("/api/app/asset/0.1.0/..%2fx")).toBe(false);
    expect(isSafeExtPath("/api/app")).toBe(false);
  });

  it("refuses anything that could leave /api/ext", () => {
    for (const url of [
      "/api/meetings",
      "/",
      "/api/ext",
      "/api/ext/../meetings",
      "/api/ext/%2e%2e/meetings",
      "/api/ext/%252e%252e/meetings",
      "/api/ext/..%2fmeetings",
      "/api/ext//meetings",
      "/api/ext/\\..\\meetings",
      "/api/ext/%00",
      "/api/ext/%E0%A4%A",
    ]) {
      expect(isSafeExtPath(url), url).toBe(false);
    }
  });

  it("lets exactly /api/mcp through, with at most an empty query string", () => {
    expect(isSafeMcpPath("/api/mcp")).toBe(true);
    expect(isSafeMcpPath("/api/mcp?")).toBe(true);
    expect(isSafeGuardPath("/api/mcp")).toBe(true);
    expect(isSafeGuardPath("/api/ext/me")).toBe(true);
  });

  it("refuses everything around /api/mcp", () => {
    for (const url of [
      "/api/mcp/",
      "/api/mcp/tokens",
      "/api/mcp?x=1",
      "/api/mcp?/../meetings",
      "/api/mcp#x",
      "/api/mcp-tokens",
      "/api/mcpx",
      "/api/MCP",
      "/api/mcp/../meetings",
      "/api/mcp%2f..%2fmeetings",
      "/api/%6dcp",
      "//api/mcp",
      "/api/mcp\\",
      "/api/assistant-tokens",
      "/api/meetings",
      "/api/devices",
      "/mcp",
      "/",
      "",
      undefined,
    ]) {
      expect(isSafeMcpPath(url), String(url)).toBe(false);
      expect(isSafeGuardPath(url), String(url)).toBe(false);
    }
  });

  it("lets exactly the signed Firefox package and its update manifest through", () => {
    expect(isSafeGuardPath("/extensao/aveia-firefox.xpi")).toBe(true);
    expect(isSafeGuardPath("/extensao/firefox-updates.json")).toBe(true);
    for (const url of [
      "/extensao/aveia-chrome.zip",
      "/extensao/",
      "/extensao/aveia-firefox.xpi?x=1",
      "/extensao/firefox-updates.json/",
      "/extensao/../api/meetings",
      "/extensao/%2e%2e/api/meetings",
      "//extensao/aveia-firefox.xpi",
    ]) {
      expect(isSafePublicExtensionPath(url), url).toBe(false);
      expect(isSafeGuardPath(url), url).toBe(false);
    }
  });

  it("lets exactly the OAuth discovery, registration and token routes through", () => {
    for (const path of OAUTH_PUBLIC_PATHS) {
      expect(isSafeOAuthPath(path), path).toBe(true);
      expect(isSafeGuardPath(path), path).toBe(true);
    }
  });

  it("keeps the authorize page and everything around the OAuth routes behind the login", () => {
    for (const url of [
      "/oauth/authorize",
      "/oauth/authorize?client_id=x",
      "/api/oauth",
      "/api/oauth/",
      "/api/oauth/authorize",
      "/api/oauth/register?x=1",
      "/api/oauth/register/",
      "/api/oauth/registerx",
      "/api/oauth/token/../../meetings",
      "/api/oauth/%2e%2e/meetings",
      "/.well-known",
      "/.well-known/",
      "/.well-known/openid-configuration",
      "/.well-known/oauth-protected-resource/",
      "/.well-known/oauth-protected-resource/api/meetings",
      "/.well-known/oauth-protected-resource/../../api/meetings",
      "//.well-known/oauth-authorization-server",
    ]) {
      expect(isSafeOAuthPath(url), url).toBe(false);
      expect(isSafeGuardPath(url), url).toBe(false);
    }
  });

  it("drops the identity headers a client could forge", () => {
    expect(
      withoutForgeableHeaders({ "X-Auth-Request-Email": "a@exemplo.com", authorization: "Bearer t" }),
    ).toEqual({ authorization: "Bearer t" });
  });
});
