import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseTokenKey, sealToken, unsealToken } from "../scripts/lib/token-reseal.mjs";
import { parseSealKey, seal, unseal } from "@/lib/calendar/seal";

describe("token reseal format", () => {
  const raw = randomBytes(32).toString("base64");

  it("reads keys the same way as the app", () => {
    expect(parseTokenKey(raw)?.equals(parseSealKey(raw)!)).toBe(true);
    expect(parseTokenKey("short")).toBeNull();
    expect(parseTokenKey(undefined)).toBeNull();
  });

  it("opens what the app sealed and the app opens what it seals", () => {
    const key = parseSealKey(raw)!;
    expect(unsealToken(seal("refresh-token", key), key)).toBe("refresh-token");
    expect(unseal(sealToken("refresh-token", key), key)).toBe("refresh-token");
  });

  it("refuses a value sealed with another key", () => {
    const key = parseSealKey(raw)!;
    const other = randomBytes(32);
    expect(unsealToken(seal("refresh-token", key), other)).toBeNull();
  });
});
