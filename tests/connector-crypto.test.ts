import { describe, expect, it } from "vitest";
import { connectorStatement, matchCode } from "@/lib/connector-crypto";
import { isConnectorRedirect, polenOrigins } from "@/lib/connectors";

describe("connector approval", () => {
  it("shows the same match code as the desktop app", async () => {
    expect(await matchCode(new Uint8Array(32))).toBe("198 958");
    expect(await matchCode(new Uint8Array(32).fill(7))).toMatch(/^\d{3} \d{3}$/);
  });

  it("signs the connector id and the client name the desktop app signs", () => {
    const statement = connectorStatement("9F1C2D3E-0000-4000-8000-000000000001", " Pólen ");
    expect(new TextDecoder().decode(statement)).toBe("9f1c2d3e-0000-4000-8000-000000000001\nPólen");
  });

  it("accepts only the Pólen address as the connector's way back", () => {
    const env = { AVEIA_POLEN_ORIGINS: "https://polen.exemplo.com, http://inseguro.exemplo.com" };
    expect(polenOrigins(env)).toEqual(["https://polen.exemplo.com"]);
    expect(isConnectorRedirect("https://polen.exemplo.com/auth/mcp/callback", env)).toBe(true);
    expect(isConnectorRedirect("https://claude.ai/api/mcp/auth_callback", env)).toBe(false);
    expect(isConnectorRedirect("http://polen.exemplo.com/auth/mcp/callback", env)).toBe(false);
    expect(isConnectorRedirect("https://polen.exemplo.com.evil.com/auth/mcp/callback", env)).toBe(false);
    expect(polenOrigins({})).toEqual([]);
    expect(isConnectorRedirect("https://polen.exemplo.com/auth/mcp/callback", {})).toBe(false);
  });
});
