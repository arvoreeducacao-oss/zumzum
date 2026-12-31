import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, createNonce, DOCUMENT_CACHE_CONTROL, servesDocument } from "@/lib/content-security";

function directives(policy: string): Map<string, string[]> {
  return new Map(policy.split(";").map((part) => part.trim().split(/\s+/)).map(([name, ...values]) => [name!, values]));
}

describe("the content security policy", () => {
  it("runs only scripts that carry the nonce of the request", () => {
    const nonce = createNonce();
    const policy = directives(contentSecurityPolicy(nonce));
    expect(policy.get("script-src")).toEqual(["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", "'wasm-unsafe-eval'"]);
    expect(policy.get("object-src")).toEqual(["'none'"]);
    expect(policy.get("base-uri")).toEqual(["'none'"]);
    expect(policy.get("frame-ancestors")).toEqual(["'none'"]);
    expect(policy.get("connect-src")).toEqual(["'self'"]);
    expect(policy.get("default-src")).toEqual(["'self'"]);
    expect(policy.get("form-action")).toEqual(["'self'"]);
    expect([...policy.values()].flat()).not.toContain("'unsafe-eval'");
    expect(policy.get("script-src")).not.toContain("'unsafe-inline'");
  });

  it("lets only the OAuth consent form hand the answer to the client", () => {
    expect(directives(contentSecurityPolicy("abc", false, "/oauth/authorize")).has("form-action")).toBe(false);
    expect(directives(contentSecurityPolicy("abc", false, "/oauth/authorize/decision")).get("form-action")).toEqual(["'self'"]);
    expect(directives(contentSecurityPolicy("abc", false, "/n/abc")).get("form-action")).toEqual(["'self'"]);
  });

  it("gives every request its own nonce", () => {
    const nonces = new Set(Array.from({ length: 50 }, () => createNonce()));
    expect(nonces.size).toBe(50);
    for (const nonce of nonces) expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });

  it("lets the dev server reload pages", () => {
    const policy = directives(contentSecurityPolicy("abc", true));
    expect(policy.get("script-src")).toContain("'unsafe-eval'");
    expect(policy.get("connect-src")).toEqual(["'self'", "ws:", "wss:"]);
  });

  it("keeps pages out of every cache and stops the CDN from rewriting them, so its scripts never meet the policy", () => {
    expect(DOCUMENT_CACHE_CONTROL.split(", ")).toEqual(["private", "no-cache", "no-store", "max-age=0", "must-revalidate", "no-transform"]);
    expect(servesDocument("/", "text/html,application/xhtml+xml")).toBe(true);
    expect(servesDocument("/configuracoes/browsers", "text/html")).toBe(true);
    expect(servesDocument("/n/abc", "text/x-component")).toBe(false);
    expect(servesDocument("/api/web/keys", "text/html")).toBe(false);
    expect(servesDocument("/api", "text/html")).toBe(false);
    expect(servesDocument("/", null)).toBe(false);
  });
});
