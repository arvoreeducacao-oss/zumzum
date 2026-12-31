import { describe, expect, it } from "vitest";
import { askAccessHref, keyWaitingDetail, lastCheckedLabel, linkFragment, openInAppHref, sealedTitle } from "@/lib/sealed-view";

describe("a meeting sealed in the app, seen on the site", () => {
  it("is named by the time it started, in Brasília", () => {
    expect(sealedTitle("2026-12-15T13:00:00.000Z")).toBe("Reunião das 10:00");
  });

  it("opens the same meeting in the computer app", () => {
    expect(openInAppHref("0d6f1c9e-7d2b-4f6a-9a51-2b7c3e1f8a40")).toBe("aveia://reuniao?id=0d6f1c9e-7d2b-4f6a-9a51-2b7c3e1f8a40");
    expect(openInAppHref("a&b")).toBe("aveia://reuniao?id=a%26b");
  });

  it("passes the key after the hash to the app and nothing else", () => {
    const fragment = `k=${"A".repeat(42)}_`;
    expect(linkFragment(`#${fragment}`)).toBe(fragment);
    expect(openInAppHref("abc-123", fragment)).toBe(`aveia://reuniao?id=abc-123#${fragment}`);
    expect(linkFragment("")).toBeNull();
    expect(linkFragment("#k=curto")).toBeNull();
    expect(linkFragment(`#${fragment}&x=1`)).toBeNull();
    expect(linkFragment(`#x=${"A".repeat(43)}`)).toBeNull();
  });

  it("asks the owner for access by e-mail, with the page and without any key", () => {
    const href = askAccessHref("lia.moreira@exemplo.com", "Reunião das 10:00", "https://zumzum.exemplo.com/n/abc-123");
    expect(href.startsWith("mailto:lia.moreira@exemplo.com?subject=")).toBe(true);
    expect(decodeURIComponent(href)).toContain("https://zumzum.exemplo.com/n/abc-123");
    expect(href).not.toContain("#");
  });

  it("says who recorded and whose computer sends the key", () => {
    expect(keyWaitingDetail("  Lia Moreira ")).toBe("Quem gravou foi Lia Moreira. A chave chega quando o ZumZum abrir no computador de Lia, e a reunião abre aqui sozinha.");
    expect(keyWaitingDetail("")).toBe("A chave chega quando o ZumZum abrir no computador de quem gravou, e a reunião abre aqui sozinha.");
  });

  it("tells when it last looked for the key, in Brasília", () => {
    expect(lastCheckedLabel("2026-12-22T14:05:00.000Z")).toBe("Última conferida às 11:05");
  });
});
