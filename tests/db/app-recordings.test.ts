import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDeviceToken } from "@/lib/users";
import { queryMeeting } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

const BASE = "http://aveia.test";

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasTestDatabase || !hasFfmpeg())("gravação do celular enviada inteira pelo Atalho", () => {
  let database: TestDatabase;
  let workDir = "";
  let dataDir = "";
  let liaToken = "";
  let liaExtension = "";
  let memo = new Uint8Array();
  let wav = new Uint8Array();
  const previousEnv = { ...process.env };

  const post = async (token: string, body: Uint8Array, type: string, query = "") => {
    const { POST } = await import("@/app/api/app/recordings/route");
    return POST(new Request(`${BASE}/api/app/recordings${query}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": type }, body: new Uint8Array(body) }));
  };

  const waitUntilSummarized = async (id: string) => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const row = await database.pool.query<{ state: string }>("SELECT state FROM meetings WHERE id = $1", [id]);
      if (row.rows[0]?.state !== "summarizing") return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  beforeAll(async () => {
    workDir = mkdtempSync(path.join(os.tmpdir(), "aveia-memo-"));
    const memoPath = path.join(workDir, "memo.m4a");
    const wavPath = path.join(workDir, "memo.wav");
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=250", "-c:a", "aac", "-b:a", "32k", "-ac", "1", memoPath]);
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=5", "-ac", "1", wavPath]);
    memo = new Uint8Array(readFileSync(memoPath));
    wav = new Uint8Array(readFileSync(wavPath));
    database = await createMigratedTestDatabase();
    dataDir = path.join(workDir, "data");
    process.env.DATABASE_URL = database.url;
    process.env.DATA_DIR = dataDir;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AI_GATEWAY_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    const lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    liaToken = (await createDeviceToken(database.pool, lia.id, "Atalho do iPhone", "app")).token;
    liaExtension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
    rmSync(workDir, { recursive: true, force: true });
  });

  it("the signed-in page sends a shared audio and gets the finished note", async () => {
    const { POST } = await import("@/app/api/meetings/import/route");
    const send = (headers: Record<string, string>) =>
      POST(new Request(`${BASE}/api/meetings/import`, { method: "POST", headers, body: new Uint8Array(wav) }), { params: Promise.resolve({}) });
    const lia = { "x-auth-request-email": "lia.moreira@exemplo.com" };
    expect((await send({ "content-type": "audio/wav" })).status).toBe(401);
    expect((await send({ ...lia, "content-type": "text/html" })).status).toBe(400);
    expect((await send({ ...lia, "content-type": "audio/wav", "sec-fetch-site": "cross-site" })).status).toBe(403);
    const sent = await send({ ...lia, "content-type": "audio/wav" });
    expect(sent.status).toBe(201);
    const { id } = (await sent.json()) as { id: string };
    await waitUntilSummarized(id);
    const row = await database.pool.query<{ seconds: number; state: string }>("SELECT seconds, state FROM meetings WHERE id = $1", [id]);
    expect(row.rows[0]?.seconds).toBe(5);
    expect(row.rows[0]?.state).not.toBe("recording");
  });

  it("só o código do app entra", async () => {
    expect((await post(liaExtension, memo, "audio/x-m4a")).status).toBe(401);
    expect((await post("", memo, "audio/x-m4a")).status).toBe(401);
  });

  it("vira uma nota já encerrada, com a duração do arquivo e um pedaço a cada dois minutos", async () => {
    const at = Date.now() - 60 * 60 * 1000;
    const response = await post(liaToken, memo, "audio/x-m4a", `?at=${at}&title=${encodeURIComponent("Conversa com a escola")}`);
    expect(response.status).toBe(201);
    const body = (await response.json()) as { id: string; url: string };
    expect(body.url).toBe(`${BASE}/n/${body.id}`);
    const meeting = await queryMeeting<{ title: string; source: string; seconds: number; started_at: Date; state: string }>(
      database.pool,
      "SELECT title, source, seconds, started_at, state FROM meetings WHERE id = $1",
      [body.id],
    );
    expect(meeting.rows[0]).toMatchObject({ title: "Conversa com a escola", source: "audio" });
    expect(meeting.rows[0]?.state).not.toBe("recording");
    expect(meeting.rows[0]?.seconds).toBeGreaterThanOrEqual(249);
    expect(meeting.rows[0]?.seconds).toBeLessThanOrEqual(251);
    expect(meeting.rows[0]?.started_at.getTime()).toBe(at);
    const chunks = await database.pool.query<{ at: string; mime: string }>("SELECT at, mime FROM audio_chunks WHERE meeting_id = $1 ORDER BY at", [body.id]);
    expect(chunks.rows.map((row) => Number(row.at) - at)).toEqual([0, 120_000, 240_000]);
    expect(new Set(chunks.rows.map((row) => row.mime))).toEqual(new Set(["audio/mp4"]));
    await waitUntilSummarized(body.id);
  });

  it("aceita outro formato e, sem instante, conta o começo para trás a partir de agora", async () => {
    const before = Date.now();
    const response = await post(liaToken, wav, "audio/wav");
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: string };
    const meeting = await queryMeeting<{ started_at: Date; title: string }>(database.pool, "SELECT started_at, title FROM meetings WHERE id = $1", [id]);
    expect(meeting.rows[0]?.title).toBe("Nova gravação");
    expect(meeting.rows[0]?.started_at.getTime()).toBeGreaterThanOrEqual(before - 6_000);
    expect(meeting.rows[0]?.started_at.getTime()).toBeLessThanOrEqual(before);
    await waitUntilSummarized(id);
  });

  const share = async (headers: Record<string, string>, file: Uint8Array, type: string) => {
    const { POST } = await import("@/app/compartilhar/route");
    const form = new FormData();
    form.append("audio", new File([new Uint8Array(file)], "Gravação 12.m4a", { type }));
    return POST(new Request(`${BASE}/compartilhar`, { method: "POST", headers, body: form }));
  };

  it("o Compartilhar do Android abre a nota nova com a sessão de quem está logado", async () => {
    const response = await share({ "x-auth-request-email": "lia.moreira@exemplo.com", "sec-fetch-site": "none" }, memo, "audio/mp4");
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toMatch(/^\/n\//);
    const id = location.pathname.slice(3);
    const owner = await database.pool.query<{ email: string }>("SELECT u.email FROM meetings m JOIN users u ON u.id = m.owner_id WHERE m.id = $1", [id]);
    expect(owner.rows[0]?.email).toBe("lia.moreira@exemplo.com");
    await waitUntilSummarized(id);
  });

  it("o Compartilhar recusa envio de outro site, sem sessão e arquivo ilegível, e explica na página do celular", async () => {
    const before = await database.pool.query<{ total: number }>("SELECT count(*)::int AS total FROM meetings");
    const crossSite = await share({ "x-auth-request-email": "lia.moreira@exemplo.com", "sec-fetch-site": "cross-site" }, memo, "audio/mp4");
    expect(crossSite.headers.get("location")).toBe(`${BASE}/configuracoes/celular?erro=outro-site`);
    const anonymous = await share({}, memo, "audio/mp4");
    expect(anonymous.headers.get("location")).toBe(`${BASE}/`);
    const junk = await share({ "x-auth-request-email": "lia.moreira@exemplo.com" }, new TextEncoder().encode("não é áudio"), "audio/mp4");
    expect(junk.headers.get("location")).toBe(`${BASE}/configuracoes/celular?erro=unreadable-audio`);
    const after = await database.pool.query<{ total: number }>("SELECT count(*)::int AS total FROM meetings");
    expect(after.rows[0]?.total).toBe(before.rows[0]?.total);
  });

  it("recusa arquivo vazio, arquivo que não é áudio e tipo errado", async () => {
    expect((await post(liaToken, new Uint8Array(), "audio/x-m4a")).status).toBe(400);
    const junk = await post(liaToken, new TextEncoder().encode("isto não é áudio"), "audio/x-m4a");
    expect(junk.status).toBe(400);
    expect(await junk.json()).toMatchObject({ error: "unreadable-audio" });
    expect((await post(liaToken, memo, "text/plain")).status).toBe(400);
  });
});
