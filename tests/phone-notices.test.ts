import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import { announceMeetingSoon, announceSummaryReady, awaitsFirstSummary, phoneNoticeEndpoint, signedCallerIdentity } from "@/lib/phone-notices";

const ENDPOINT = "https://notices.example.com/signed/v1/notices";
const env = { AVEIA_PHONE_NOTICE_URL: ENDPOINT, AVEIA_PUBLIC_URL: "https://zumzum.example.com/", ALLOWED_DOMAINS: "exemplo.com" };
const credentials = async () => ({ accessKeyId: "AKIDEXAMPLE", secretAccessKey: "example-secret", sessionToken: "example-session" });
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function ownedBy(email: string | null) {
  const query = vi.fn(async () => ({ rows: email ? [{ email }] : [], rowCount: email ? 1 : 0 }));
  return { db: { query } as unknown as Db, query };
}

function answering(...statuses: (number | Error)[]) {
  return vi.fn(async (_url: string, _init: RequestInit) => {
    void _url;
    void _init;
    const next = statuses.length > 1 ? statuses.shift()! : statuses[0]!;
    if (next instanceof Error) throw next;
    return new Response(null, { status: next });
  });
}

type Identity = { url: string; method: string; headers: { key: string; value: string }[] };

const identityOf = (header: string): Identity => JSON.parse(decodeURIComponent(header)) as Identity;

describe("phone notice", () => {
  const logged = vi.spyOn(console, "error");

  beforeEach(() => {
    logged.mockImplementation(() => {});
  });

  afterEach(() => {
    logged.mockReset();
  });

  async function announce(fetcher: ReturnType<typeof answering>, email: string | null = "lia@exemplo.com") {
    await announceSummaryReady(ownedBy(email).db, "m1", { env, credentials, fetcher: fetcher as unknown as typeof fetch, waitsMs: [0, 0] });
  }

  it("sends a generic text and the meeting link to the owner", async () => {
    const fetcher = answering(202);
    await announce(fetcher, "Lia@Exemplo.com");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(ENDPOINT);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body as string)).toEqual({
      id: "summary:m1",
      to: ["lia@exemplo.com"],
      title: "O resumo da reunião ficou pronto",
      body: "Toque para ler no ZumZum.",
      url: "https://zumzum.example.com/n/m1",
    });
    expect(logged).not.toHaveBeenCalled();
  });

  it("proves who is calling with a signed request that covers the hash of the body", async () => {
    const fetcher = answering(202);
    await announce(fetcher);
    const init = fetcher.mock.calls[0]![1];
    const sent = init.headers as Record<string, string>;
    expect(Object.keys(sent)).toEqual(["content-type", "x-ferrao-identity"]);
    expect(sent["content-type"]).toBe("application/json");
    const identity = identityOf(sent["x-ferrao-identity"]!);
    expect(identity.url).toBe("https://sts.us-east-1.amazonaws.com?Action=GetCallerIdentity&Version=2011-06-15");
    expect(identity.method).toBe("POST");
    expect(identity.headers.map((header) => header.key)).toEqual(["host", "x-amz-date", "x-amz-security-token", "x-ferrao-body-sha256", "Authorization"]);
    const values = new Map(identity.headers.map((header) => [header.key, header.value]));
    expect(values.get("host")).toBe("sts.us-east-1.amazonaws.com");
    expect(values.get("x-amz-security-token")).toBe("example-session");
    expect(values.get("x-ferrao-body-sha256")).toBe(sha256(init.body as string));
    expect(values.get("Authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/sts\/aws4_request, SignedHeaders=host;x-amz-date;x-amz-security-token;x-ferrao-body-sha256, Signature=[0-9a-f]{64}$/);
  });

  it("signs a fixed request the way AWS does", () => {
    const at = new Date("2026-01-02T03:04:05.678Z");
    const identity = identityOf(signedCallerIdentity({ accessKeyId: "AKIDEXAMPLE", secretAccessKey: "example-secret" }, sha256("{}"), at));
    expect(identity.headers.map((header) => header.key)).toEqual(["host", "x-amz-date", "x-ferrao-body-sha256", "Authorization"]);
    expect(identity.headers.at(-1)!.value).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20260102/us-east-1/sts/aws4_request, SignedHeaders=host;x-amz-date;x-ferrao-body-sha256, Signature=cce8ebbcf8011484c7f4557fa432b43f334ba4d083bc4de4a5ee2caf116ee63b",
    );
  });

  it("does nothing without the variable", async () => {
    const { db, query } = ownedBy("lia@exemplo.com");
    const fetcher = answering(202);
    const off = { ...env, AVEIA_PHONE_NOTICE_URL: undefined };
    await announceSummaryReady(db, "m1", { env: off, credentials, fetcher: fetcher as unknown as typeof fetch });
    expect(await awaitsFirstSummary(db, "m1", off)).toBe(false);
    expect(query).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(phoneNoticeEndpoint({ AVEIA_PHONE_NOTICE_URL: "http://notices.example.com" })).toBeNull();
  });

  it("only notifies an address of the company domains", async () => {
    const fetcher = answering(202);
    await announce(fetcher, "lia@outro.com");
    await announce(fetcher, null);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not repeat a refusal", async () => {
    const fetcher = answering(400);
    await announce(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls).toEqual([["[aveia] phone notice was not delivered: status 400"]]);
  });

  it("repeats a server failure and a network failure with the same notice, three times at most", async () => {
    const recovered = answering(503, new TypeError("fetch failed"), 202);
    await announce(recovered);
    expect(recovered).toHaveBeenCalledTimes(3);
    expect(new Set(recovered.mock.calls.map((call) => call[1].body)).size).toBe(1);
    expect(logged).not.toHaveBeenCalled();
    const down = answering(500);
    await announce(down);
    expect(down).toHaveBeenCalledTimes(3);
    expect(logged.mock.calls).toEqual([["[aveia] phone notice was not delivered: status 500"]]);
  });

  it("never throws and logs no meeting data when the database fails", async () => {
    const db = { query: vi.fn(async () => Promise.reject(new Error("m1 lia@exemplo.com"))) } as unknown as Db;
    await expect(announceSummaryReady(db, "m1", { env })).resolves.toBeUndefined();
    expect(await awaitsFirstSummary(db, "m1", env)).toBe(false);
    expect(logged.mock.calls).toEqual([["[aveia] phone notice failed with Error"], ["[aveia] phone notice failed with Error"]]);
  });

  it("tells the hour of a meeting in the notice, and its name only in the card, with the same id for the same start", async () => {
    const fetcher = answering(202);
    const send = (startsAt: string) =>
      announceMeetingSoon("Lia@Exemplo.com", { id: "abc_20261223T173000Z", title: "Planejamento", startsAt, endsAt: "2026-12-23T19:00:00.000Z" }, { env, credentials, fetcher: fetcher as unknown as typeof fetch });
    expect(await send("2026-12-23T17:30:00.000Z")).toBe(true);
    await send("2026-12-23T17:30:00.000Z");
    await send("2026-12-23T18:00:00.000Z");
    const [first, again, moved] = fetcher.mock.calls.map((call) => JSON.parse(call[1].body as string) as Record<string, unknown>);
    expect(first).toEqual({
      id: expect.stringMatching(/^soon:[0-9a-f]{64}$/),
      to: ["lia@exemplo.com"],
      title: "Sua reunião vai começar",
      body: "Começa às 14:30. Toque para abrir no ZumZum.",
      url: "https://zumzum.example.com/agenda/abc_20261223T173000Z",
      card: { title: "Planejamento", startsAt: "2026-12-23T17:30:00.000Z", endsAt: "2026-12-23T19:00:00.000Z", until: "2026-12-23T17:45:00.000Z" },
    });
    expect(again).toEqual(first);
    expect(moved!.id).not.toBe(first!.id);
    const down = answering(500);
    expect(await announceMeetingSoon("lia@exemplo.com", { id: "abc", title: "Planejamento", startsAt: "2026-12-23T17:30:00.000Z", endsAt: "2026-12-23T17:40:00.000Z" }, { env, credentials, fetcher: down as unknown as typeof fetch, waitsMs: [0, 0] })).toBe(false);
  });

  it("takes the card off the screen when a short meeting ends, and sends none without an end", async () => {
    const fetcher = answering(202);
    const send = (endsAt: string) =>
      announceMeetingSoon("lia@exemplo.com", { id: "abc", title: "Planejamento ".repeat(30), startsAt: "2026-12-23T17:30:00.000Z", endsAt }, { env, credentials, fetcher: fetcher as unknown as typeof fetch });
    await send("2026-12-23T17:40:00.000Z");
    await send("2026-12-23T17:30:00.000Z");
    const [short, endless] = fetcher.mock.calls.map((call) => JSON.parse(call[1].body as string) as { card?: { title: string; until: string } });
    expect(short!.card!.until).toBe("2026-12-23T17:40:00.000Z");
    expect(short!.card!.title).toHaveLength(120);
    expect(endless).not.toHaveProperty("card");
  });
});
