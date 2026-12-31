import { describe, expect, it } from "vitest";
import { transcriptToPlainText } from "@/lib/format";
import { appTranscriptOf, COLMEIA_ANSWER_BYTES, parseAppLines, rejectedFields, COLMEIA_BODY_BYTES, COLMEIA_TRANSCRIPT_CHARS, colmeiaTarget, fittedBody, postConversation, type ColmeiaConversation } from "@/lib/colmeia";

const TOKEN = "t".repeat(40);
const ON = { AVEIA_COLMEIA: "on", COLMEIA_HOOK_URL: "https://colmeia.exemplo.com/hooks/conversations", COLMEIA_INBOUND_TOKEN: TOKEN };

function conversation(transcript: string): ColmeiaConversation {
  return { externalId: "m1", startedAt: "2026-12-16T12:00:00.000Z", minutes: 30, participants: ["a@exemplo.com", "b@exemplo.com"], link: null, transcript };
}

describe("Colmeia target", () => {
  it("stays off without the switch, the address or a long token", () => {
    expect(colmeiaTarget({})).toBeNull();
    expect(colmeiaTarget({ ...ON, AVEIA_COLMEIA: "off" })).toBeNull();
    expect(colmeiaTarget({ ...ON, COLMEIA_HOOK_URL: "" })).toBeNull();
    expect(colmeiaTarget({ ...ON, COLMEIA_INBOUND_TOKEN: "short" })).toBeNull();
  });

  it("accepts https anywhere and http only on this machine", () => {
    expect(colmeiaTarget(ON)?.url).toBe("https://colmeia.exemplo.com/hooks/conversations");
    expect(colmeiaTarget({ ...ON, COLMEIA_HOOK_URL: "http://colmeia.exemplo.com/hooks/conversations" })).toBeNull();
    expect(colmeiaTarget({ ...ON, COLMEIA_HOOK_URL: "http://127.0.0.1:4555/hooks/conversations" })?.url).toBe("http://127.0.0.1:4555/hooks/conversations");
    expect(colmeiaTarget({ ...ON, COLMEIA_HOOK_URL: "https://user:pass@colmeia.exemplo.com/" })).toBeNull();
  });

  it("sends the Access headers only when both halves exist", () => {
    expect(colmeiaTarget({ ...ON, COLMEIA_ACCESS_CLIENT_ID: "id" })).toMatchObject({ accessClientId: null, accessClientSecret: null });
    expect(colmeiaTarget({ ...ON, COLMEIA_ACCESS_CLIENT_ID: "id", COLMEIA_ACCESS_CLIENT_SECRET: "secret" })).toMatchObject({ accessClientId: "id", accessClientSecret: "secret" });
  });
});

describe("Colmeia body", () => {
  it("keeps a normal transcript whole", () => {
    const body = JSON.parse(fittedBody(conversation("Lia (10:00)\noi"))) as Record<string, unknown>;
    expect(body).toMatchObject({ source: "zumzum", externalId: "m1", channel: "meeting", transcript: "Lia (10:00)\noi" });
  });

  it("cuts a long transcript to the Colmeia limits", () => {
    const long = JSON.parse(fittedBody(conversation("a".repeat(COLMEIA_TRANSCRIPT_CHARS + 5000)))) as { transcript: string };
    expect(long.transcript.length).toBe(COLMEIA_TRANSCRIPT_CHARS);
    const wide = fittedBody(conversation("ç\n".repeat(COLMEIA_TRANSCRIPT_CHARS / 2)));
    expect(Buffer.byteLength(wide)).toBeLessThanOrEqual(COLMEIA_BODY_BYTES);
    expect((JSON.parse(wide) as { transcript: string }).transcript.length).toBeGreaterThan(120_000);
  });

  it("sends the lines whole next to the transcript when they fit", () => {
    const lines = [
      { speaker: "Lia", email: "lia@exemplo.com", at: "2026-12-16T12:00:01.000Z", text: "oi" },
      { speaker: "Pessoa 2", at: "2026-12-16T12:01:05.000Z", text: "tudo bem" },
    ];
    const whole = transcriptToPlainText("1:1", lines);
    const body = JSON.parse(fittedBody({ ...conversation(whole), lines, title: "1:1" })) as Record<string, unknown>;
    expect(body.lines).toEqual(lines);
    expect(body.transcript).toBe(whole);
    expect(body).not.toHaveProperty("title");
    expect(JSON.parse(fittedBody(conversation("x")))).not.toHaveProperty("lines");
  });

  it("cuts a long meeting at a whole line, the same in the lines and in the transcript", () => {
    const lines = Array.from({ length: 4000 }, (_, index) => ({ speaker: "Lia", at: new Date(Date.UTC(2026, 11, 16, 12, 0, index)).toISOString(), text: `${index} ${"ç".repeat(150)}` }));
    const body = fittedBody({ ...conversation(transcriptToPlainText("1:1", lines)), lines, title: "1:1" });
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(COLMEIA_BODY_BYTES);
    const parsed = JSON.parse(body) as { transcript: string; lines: typeof lines };
    expect(parsed.lines.length).toBeGreaterThan(100);
    expect(parsed.lines.length).toBeLessThan(lines.length);
    expect(parsed.lines).toEqual(lines.slice(0, parsed.lines.length));
    expect(parsed.transcript).toBe(transcriptToPlainText("1:1", parsed.lines));
    expect(parsed.transcript.length).toBeLessThanOrEqual(COLMEIA_TRANSCRIPT_CHARS);
  });

  it("sends a single line longer than the limits as a cut transcript with no lines", () => {
    const lines = [{ speaker: "Lia", at: "2026-12-16T12:00:01.000Z", text: "a".repeat(COLMEIA_TRANSCRIPT_CHARS + 10) }];
    const parsed = JSON.parse(fittedBody({ ...conversation(transcriptToPlainText("1:1", lines)), lines, title: "1:1" })) as { transcript: string; lines: unknown[] };
    expect(parsed.lines).toEqual([]);
    expect(parsed.transcript.length).toBe(COLMEIA_TRANSCRIPT_CHARS);
  });

  it("reads only the names of the fields Colmeia refused, never their values", async () => {
    const answer = (body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 400 });
    expect(await rejectedFields(answer({ error: { code: "invalid", field: "lines.3.email" } }))).toEqual(["lines.3.email"]);
    expect(await rejectedFields(answer({ issues: [{ path: ["participants", 0], message: "Lia Moreira is not valid" }, { path: ["startedAt"] }] }))).toEqual(["participants.0", "startedAt"]);
    expect(await rejectedFields(answer({ fields: ["minutes", "a value with spaces"] }))).toEqual(["minutes"]);
    expect(await rejectedFields(answer({ field: "lia@exemplo.com" }))).toEqual([]);
    expect(await rejectedFields(answer("not json"))).toEqual([]);
    const target = colmeiaTarget(ON)!;
    const refused = (async () => answer({ field: "lines" })) as unknown as typeof fetch;
    expect(await postConversation(target, conversation("x"), refused)).toEqual({ outcome: "rejected", status: 400, keepAudio: false, fields: ["lines"] });
  });

  it("never follows a redirect and reads the answer as an outcome", async () => {
    const target = colmeiaTarget(ON)!;
    const answer = (status: number) => (async (_url: unknown, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, { status });
    }) as unknown as typeof fetch;
    expect(await postConversation(target, conversation("x"), answer(200))).toEqual({ outcome: "stored", status: 200, keepAudio: false });
    expect(await postConversation(target, conversation("x"), answer(202))).toEqual({ outcome: "ignored", status: 202, keepAudio: false });
    expect(await postConversation(target, conversation("x"), answer(400))).toEqual({ outcome: "rejected", status: 400, keepAudio: false, fields: [] });
    expect(await postConversation(target, conversation("x"), answer(302))).toEqual({ outcome: "failed", status: 302, keepAudio: false });
    expect(await postConversation(target, conversation("x"), answer(401))).toEqual({ outcome: "failed", status: 401, keepAudio: false });
    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await postConversation(target, conversation("x"), offline)).toEqual({ outcome: "failed", status: null, keepAudio: false });
  });

  it("reads the request to keep the audio from the answer and tolerates any other body", async () => {
    const target = colmeiaTarget(ON)!;
    const answer = (status: number, body: string | null) => (async () => new Response(body, { status })) as unknown as typeof fetch;
    expect(await postConversation(target, conversation("x"), answer(200, '{"status":"stored","keepAudio":true}'))).toEqual({ outcome: "stored", status: 200, keepAudio: true });
    expect(await postConversation(target, conversation("x"), answer(202, '{"keepAudio":true}'))).toEqual({ outcome: "ignored", status: 202, keepAudio: true });
    expect((await postConversation(target, conversation("x"), answer(200, '{"keepAudio":"true"}'))).keepAudio).toBe(false);
    expect((await postConversation(target, conversation("x"), answer(200, '{"status":"stored"}'))).keepAudio).toBe(false);
    expect((await postConversation(target, conversation("x"), answer(200, "[true]"))).keepAudio).toBe(false);
    expect((await postConversation(target, conversation("x"), answer(200, "not json"))).keepAudio).toBe(false);
    expect((await postConversation(target, conversation("x"), answer(200, null))).keepAudio).toBe(false);
    expect(await postConversation(target, conversation("x"), answer(200, `{"keepAudio":true,"pad":"${"a".repeat(COLMEIA_ANSWER_BYTES)}"}`))).toEqual({ outcome: "stored", status: 200, keepAudio: false });
    expect((await postConversation(target, conversation("x"), answer(400, '{"keepAudio":true}'))).keepAudio).toBe(false);
  });

  it("reads only well formed app lines and writes them like the app does", () => {
    expect(parseAppLines("x")).toBeUndefined();
    expect(parseAppLines([{ speaker: "Lia", startMs: 1.5, text: "oi" }, { speaker: "Lia", startMs: 1, text: "  " }])).toBeUndefined();
    const lines = parseAppLines([{ speaker: " Lia ", email: "Lia@Exemplo.com", startMs: 1_000, text: " oi " }, { speaker: "Pessoa 2", startMs: 65_000, text: "tudo bem" }])!;
    expect(lines).toEqual([
      { speaker: "Lia", email: "lia@exemplo.com", startMs: 1_000, text: "oi" },
      { speaker: "Pessoa 2", email: null, startMs: 65_000, text: "tudo bem" },
    ]);
    expect(appTranscriptOf(lines)(2)).toBe("Lia (00:01)\noi\n\nPessoa 2 (01:05)\ntudo bem");
    expect(appTranscriptOf(lines)(1)).toBe("Lia (00:01)\noi");
  });
});
