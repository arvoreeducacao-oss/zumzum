import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Legacy = {
  id: string;
  revision: string;
  visibility: string;
  shareTranscript: boolean;
  fields: Record<string, string>;
  blocks: { minute: number; text: string }[];
  audience: { email: string; keyVersion: number; kinds: string[] }[];
  sharedWith: string[];
};

const BASE = "http://aveia.test";

const MODULES = {
  list: () => import("@/app/api/app/e2e/legacy/route"),
  legacy: () => import("@/app/api/app/e2e/legacy/[id]/route"),
  convert: () => import("@/app/api/app/e2e/meetings/[id]/convert/route"),
  sealed: () => import("@/app/api/app/e2e/meetings/[id]/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, params: Record<string, string> = {}, body?: unknown, query = ""): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler;
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  return handler(new Request(`${BASE}/api/app/e2e/legacy/${params.id ?? ""}${query}`, init), { params: Promise.resolve(params) });
}

function sealed(): string {
  return `e2e:v1:${randomBytes(64).toString("base64url")}`;
}

function wrap(email: string, kind: string, keyVersion = 1): Record<string, unknown> {
  return { email, kind, keyVersion, wrap: randomBytes(80).toString("base64url") };
}

function ownerWraps(email: string): Record<string, unknown>[] {
  return ["owner", "summary", "transcript"].map((kind) => wrap(email, kind));
}

async function errorOf(response: Response): Promise<{ status: number; error: string }> {
  return { status: response.status, error: ((await response.json()) as { error: string }).error };
}

describe.skipIf(!hasTestDatabase)("old meetings move to the sealed format through the owner's app", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let bia: Person;
  const tokens = { lia: "", caio: "" };
  const previousEnv = { ...process.env };
  const startedAt = new Date("2026-11-03T13:00:00.000Z");

  async function addKey(person: Person, version = 1): Promise<void> {
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, $2, $3, $4)", [person.id, version, randomBytes(64), randomBytes(64)]);
  }

  async function meeting(owner: Person, extra: { state?: string; visibility?: string; shareTranscript?: boolean; deleted?: boolean; startedAt?: Date; folderId?: string } = {}): Promise<string> {
    const id = `m-${randomBytes(6).toString("hex")}`;
    await database.pool.query(
      `INSERT INTO meetings (id, owner_id, title, state, source, visibility, share_transcript, started_at, seconds, deleted_at, folder_id)
       VALUES ($1, $2, 'Revisão do piloto', $3, 'audio', $4, $5, $6, 900, $7, $8)`,
      [id, owner.id, extra.state ?? "ready", extra.visibility ?? "private", extra.shareTranscript ?? true, extra.startedAt ?? startedAt, extra.deleted ? new Date() : null, extra.folderId ?? null],
    );
    return id;
  }

  async function teamFolder(creator: Person): Promise<string> {
    const folder = await database.pool.query<{ id: string }>("INSERT INTO folders (name, created_by) VALUES ('Time do piloto', $1) RETURNING id", [creator.id]);
    const id = folder.rows[0]?.id ?? "";
    await database.pool.query("INSERT INTO folder_members (folder_id, user_id) VALUES ($1, $2), ($1, $3)", [id, creator.id, caio.id]);
    return id;
  }

  async function share(meetingId: string, email: string): Promise<void> {
    await database.pool.query("INSERT INTO meeting_shares (meeting_id, email) VALUES ($1, $2)", [meetingId, email]);
  }

  async function sealedCount(id: string): Promise<number> {
    return (await database.pool.query("SELECT 1 FROM meeting_e2e WHERE meeting_id = $1", [id])).rows.length;
  }

  async function line(meetingId: string, offsetMs: number, speaker: string, text: string): Promise<void> {
    await database.pool.query("INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, $2, $3, 'mic', $4, $5)", [
      meetingId,
      `k-${randomBytes(4).toString("hex")}`,
      new Date(startedAt.getTime() + offsetMs),
      speaker,
      text,
    ]);
  }

  async function fullMeeting(owner: Person, extra: { visibility?: string; shareTranscript?: boolean; folderId?: string } = {}): Promise<string> {
    const id = await meeting(owner, extra);
    await line(id, 5_000, "Lia Moreira", "Bom dia, vamos começar.");
    await line(id, 20_000, "Caio Tavares", "Trouxe os números do piloto.");
    await line(id, 61_000, "Lia Moreira", "Então fechamos março.");
    await line(id, 62_000, "Lia Moreira", "  ");
    const generated = {
      summary: "O time fechou o piloto.",
      sections: [{ title: "Decisões", items: [{ text: "Lançar em março [P1]", mine: true }] }, { title: "Vazia", items: [] }],
      templateName: "Geral",
      model: "m",
      tasks: [{ id: "00000000000000a1", text: "Mandar a proposta", owner: "Lia", kind: "explicit", mine: true }],
    };
    await database.pool.query("INSERT INTO notes (meeting_id, my_notes, generated) VALUES ($1, $2, $3::jsonb)", [id, "lembrar do contrato", JSON.stringify(generated)]);
    return id;
  }

  async function legacyOf(id: string, token = tokens.lia): Promise<Legacy> {
    const response = await call("legacy", "GET", token, { id });
    expect(response.status).toBe(200);
    return ((await response.json()) as { meeting: Legacy }).meeting;
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    bia = await insertUser(database.pool, "bia.nunes@exemplo.com", "Bia Nunes");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.caio = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    await addKey(lia);
    await addKey(caio);
    await addKey(caio, 2);
  });

  beforeEach(() => {
    process.env.AVEIA_E2E = "on";
    process.env.AVEIA_E2E_CONVERT = "on";
    delete process.env.AVEIA_E2E_CONVERT_EMAILS;
    delete process.env.AVEIA_E2E_CONVERT_SCOPE;
  });

  afterAll(async () => {
    process.env = previousEnv;
    delete (globalThis as GlobalWithPool).aveiaPool;
    await database?.drop();
  });

  it("stays closed while end-to-end is off for the account", async () => {
    const id = await fullMeeting(lia);
    process.env.AVEIA_E2E = "off";
    expect((await call("list", "GET", tokens.lia)).status).toBe(404);
    expect((await call("legacy", "GET", tokens.lia, { id })).status).toBe(404);
    expect((await call("convert", "POST", tokens.lia, { id }, { revision: "0".repeat(32), wraps: ownerWraps(lia.email) })).status).toBe(404);
  });

  it("lists nothing and converts nothing while the conversion is paused", async () => {
    process.env.AVEIA_E2E_CONVERT = "off";
    const id = await fullMeeting(lia);
    const listed = (await (await call("list", "GET", tokens.lia)).json()) as { ids: string[]; total: number };
    expect(listed).toEqual({ ids: [], total: 0, next: null });
    expect(await errorOf(await call("legacy", "GET", tokens.lia, { id }))).toEqual({ status: 409, error: "convert-off" });
    expect(await errorOf(await call("convert", "POST", tokens.lia, { id }, { revision: "0".repeat(32), wraps: ownerWraps(lia.email) }))).toEqual({ status: 409, error: "convert-off" });
    expect((await database.pool.query("SELECT 1 FROM meeting_e2e WHERE meeting_id = $1", [id])).rows).toHaveLength(0);
  });

  it("converts only for the listed emails while the conversion is not on for everyone", async () => {
    process.env.AVEIA_E2E_CONVERT = "off";
    process.env.AVEIA_E2E_CONVERT_EMAILS = ` ${lia.email.toUpperCase()} ,outra.pessoa@exemplo.com`;
    const mine = await fullMeeting(lia);
    const theirs = await fullMeeting(caio);
    const listed = (await (await call("list", "GET", tokens.lia)).json()) as { ids: string[] };
    expect(listed.ids).toContain(mine);
    const legacy = await legacyOf(mine);
    expect((await call("convert", "POST", tokens.lia, { id: mine }, { revision: legacy.revision, fields: { title: sealed() }, wraps: ownerWraps(lia.email), blocks: [] })).status).toBe(200);
    expect(await sealedCount(mine)).toBe(1);
    expect(await (await call("list", "GET", tokens.caio)).json()).toEqual({ ids: [], total: 0, next: null });
    expect(await errorOf(await call("legacy", "GET", tokens.caio, { id: theirs }))).toEqual({ status: 409, error: "convert-off" });
    expect(await errorOf(await call("convert", "POST", tokens.caio, { id: theirs }, { revision: "0".repeat(32), wraps: ownerWraps(caio.email) }))).toEqual({ status: 409, error: "convert-off" });
    expect(await sealedCount(theirs)).toBe(0);
  });

  it("in the private scope, lists and seals only meetings nobody else can open", async () => {
    const owner = await insertUser(database.pool, `ana.${randomBytes(3).toString("hex")}@exemplo.com`, "Ana Prado");
    const token = (await createDeviceToken(database.pool, owner.id, "Mac da Ana", "app")).token;
    await addKey(owner);
    const folder = await teamFolder(owner);
    const alone = await fullMeeting(owner);
    const byPeople = await fullMeeting(owner, { visibility: "people" });
    await share(byPeople, caio.email);
    const privateWithShare = await fullMeeting(owner);
    await share(privateWithShare, caio.email);
    const inTeam = await fullMeeting(owner, { visibility: "folder", folderId: folder });
    const privateInTeam = await fullMeeting(owner, { folderId: folder });
    const byLink = await fullMeeting(owner, { visibility: "link" });
    const outOfScope = [byPeople, privateWithShare, inTeam, privateInTeam, byLink];
    const revisions = new Map<string, string>();
    for (const id of outOfScope) revisions.set(id, (await legacyOf(id, token)).revision);
    for (const scope of ["private", "privat"]) {
      process.env.AVEIA_E2E_CONVERT_SCOPE = scope;
      expect(await (await call("list", "GET", token)).json()).toEqual({ ids: [alone], total: 1, next: null });
      for (const id of outOfScope) {
        expect(await errorOf(await call("legacy", "GET", token, { id }))).toEqual({ status: 409, error: "shared" });
        const body = { revision: revisions.get(id), fields: { title: sealed() }, wraps: ownerWraps(owner.email), blocks: [] };
        expect(await errorOf(await call("convert", "POST", token, { id }, body))).toEqual({ status: 409, error: "shared" });
        expect(await sealedCount(id)).toBe(0);
      }
    }
    const legacy = await legacyOf(alone, token);
    expect(legacy.audience).toEqual([]);
    expect(legacy.sharedWith).toEqual([]);
    expect((await call("convert", "POST", token, { id: alone }, { revision: legacy.revision, fields: { title: sealed() }, wraps: ownerWraps(owner.email), blocks: [] })).status).toBe(200);
    expect(await sealedCount(alone)).toBe(1);
  });

  it("in the private scope, refuses a meeting shared after the app read it", async () => {
    process.env.AVEIA_E2E_CONVERT_SCOPE = "private";
    const id = await fullMeeting(lia);
    const legacy = await legacyOf(id);
    await share(id, caio.email);
    expect(await errorOf(await call("convert", "POST", tokens.lia, { id }, { revision: legacy.revision, fields: { title: sealed() }, wraps: ownerWraps(lia.email), blocks: [] }))).toEqual({ status: 409, error: "shared" });
    expect(await sealedCount(id)).toBe(0);
  });

  it("hands the owner the meeting already in the sealed field shapes", async () => {
    const id = await fullMeeting(lia, { visibility: "people" });
    await database.pool.query("INSERT INTO meeting_shares (meeting_id, email) VALUES ($1, $2), ($1, $3)", [id, caio.email, bia.email]);
    const legacy = await legacyOf(id);
    expect(legacy.revision).toMatch(/^[0-9a-f]{32}$/);
    expect(legacy.fields.title).toBe("Revisão do piloto");
    expect(JSON.parse(legacy.fields.summary ?? "")).toEqual({
      summary: "O time fechou o piloto.",
      sections: [{ title: "Decisões", items: [{ text: "Lançar em março", mine: true }] }, { title: "Vazia", items: [] }],
      templateName: "Geral",
      model: "m",
    });
    expect(JSON.parse(legacy.fields.tasks ?? "")).toEqual([{ id: "00000000000000a1", text: "Mandar a proposta", owner: "Lia", kind: "explicit", mine: true }]);
    expect(legacy.fields.ownerNotes).toBe("lembrar do contrato");
    expect(JSON.parse(legacy.fields.speakers ?? "")).toEqual({ "0": "Lia Moreira", "1": "Caio Tavares" });
    expect(JSON.parse(legacy.fields.participants ?? "[]").every((person: { name?: unknown }) => typeof person.name === "string")).toBe(true);
    expect(legacy.blocks.map((block) => block.minute)).toEqual([0, 1]);
    expect(JSON.parse(legacy.blocks[0]?.text ?? "")).toEqual([
      { speaker: 0, text: "Bom dia, vamos começar.", startMs: 5_000, endMs: 20_000 },
      { speaker: 1, text: "Trouxe os números do piloto.", startMs: 20_000, endMs: 20_000 },
    ]);
    expect(JSON.parse(legacy.blocks[1]?.text ?? "")).toEqual([{ speaker: 0, text: "Então fechamos março.", startMs: 61_000, endMs: 61_000 }]);
    expect(legacy.audience).toEqual([{ email: caio.email, keyVersion: 2, kinds: ["summary", "transcript"] }]);
    expect(legacy.sharedWith).toEqual([bia.email, caio.email]);
  });

  it("seals a meeting open by link for its owner only, with no link key", async () => {
    const id = await fullMeeting(lia, { visibility: "link" });
    const listed = await call("list", "GET", tokens.lia);
    expect(((await listed.json()) as { ids: string[] }).ids).toContain(id);
    const legacy = await legacyOf(id);
    expect(legacy.visibility).toBe("link");
    expect(legacy.audience).toEqual([]);
    const body = { revision: legacy.revision, fields: { title: sealed() }, wraps: ownerWraps(lia.email), blocks: [] };
    expect((await call("convert", "POST", tokens.lia, { id }, body)).status).toBe(200);
    expect((await database.pool.query("SELECT 1 FROM meeting_link_wraps WHERE meeting_id = $1", [id])).rows).toHaveLength(0);
    expect((await database.pool.query<{ visibility: string }>("SELECT visibility FROM meetings WHERE id = $1", [id])).rows[0]?.visibility).toBe("link");
  });

  it("leaves a meeting longer than a day in the old format", async () => {
    const id = await fullMeeting(lia);
    await line(id, 86_400_000 + 5_000, "Lia Moreira", "Ainda gravando no dia seguinte.");
    const listed = await call("list", "GET", tokens.lia);
    expect(((await listed.json()) as { ids: string[] }).ids).not.toContain(id);
    expect(await errorOf(await call("legacy", "GET", tokens.lia, { id }))).toEqual({ status: 422, error: "too-long" });
    const converted = await call("convert", "POST", tokens.lia, { id }, { revision: "a".repeat(32), fields: { title: sealed() }, wraps: ownerWraps(lia.email), blocks: [] });
    expect(await errorOf(converted)).toEqual({ status: 422, error: "too-long" });
    const heads = await database.pool.query("SELECT 1 FROM meeting_e2e WHERE meeting_id = $1", [id]);
    expect(heads.rows).toHaveLength(0);
  });

  it("answers only the owner, and only for finished meetings that are not sealed yet", async () => {
    const id = await fullMeeting(lia);
    expect(await errorOf(await call("legacy", "GET", tokens.caio, { id }))).toEqual({ status: 403, error: "forbidden" });
    const live = await meeting(lia, { state: "recording" });
    expect(await errorOf(await call("legacy", "GET", tokens.lia, { id: live }))).toEqual({ status: 409, error: "not-ready" });
    const trashed = await meeting(lia, { deleted: true });
    expect((await call("legacy", "GET", tokens.lia, { id: trashed })).status).toBe(404);
  });

  it("lists the owner's meetings still in the old format, newest first", async () => {
    const owner = await insertUser(database.pool, `rui.${randomBytes(3).toString("hex")}@exemplo.com`, "Rui Prado");
    const token = (await createDeviceToken(database.pool, owner.id, "Mac do Rui", "app")).token;
    await addKey(owner);
    const older = await meeting(owner, { startedAt: new Date("2026-10-01T10:00:00Z") });
    const newer = await meeting(owner, { startedAt: new Date("2026-10-02T10:00:00Z") });
    await meeting(owner, { state: "summarizing" });
    await meeting(owner, { deleted: true });
    const first = (await (await call("list", "GET", token)).json()) as { ids: string[]; total: number; next: string | null };
    expect(first).toEqual({ ids: [newer, older], total: 2, next: null });
    const after = (await (await call("list", "GET", token, {}, undefined, `?after=${newer}`)).json()) as { ids: string[] };
    expect(after.ids).toEqual([older]);
  });

  it("seals the whole meeting in one step and refuses a second time", async () => {
    const id = await fullMeeting(lia);
    const legacy = await legacyOf(id);
    const before = await database.pool.query("SELECT m.title, n.my_notes, n.generated::text AS generated, (SELECT count(*)::int FROM transcript_lines t WHERE t.meeting_id = m.id) AS lines FROM meetings m JOIN notes n ON n.meeting_id = m.id WHERE m.id = $1", [id]);
    const fields = Object.fromEntries(Object.keys(legacy.fields).map((name) => [name, sealed()]));
    const blocks = legacy.blocks.map((block) => ({ minute: block.minute, sealed: sealed() }));
    const response = await call("convert", "POST", tokens.lia, { id }, { revision: legacy.revision, fields, wraps: ownerWraps(lia.email), blocks });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ fields: Object.keys(fields), wraps: 3, blocks: 2 });
    const opened = (await (await call("sealed", "GET", tokens.lia, { id })).json()) as { meeting: { fields: Record<string, string>; blocks: { minute: number; sealed: string }[] } };
    expect(opened.meeting.fields).toEqual(fields);
    expect(opened.meeting.blocks).toEqual(blocks);
    const after = await database.pool.query("SELECT m.title, n.my_notes, n.generated::text AS generated, (SELECT count(*)::int FROM transcript_lines t WHERE t.meeting_id = m.id) AS lines FROM meetings m JOIN notes n ON n.meeting_id = m.id WHERE m.id = $1", [id]);
    expect(after.rows).toEqual(before.rows);
    expect(await errorOf(await call("convert", "POST", tokens.lia, { id }, { revision: legacy.revision, fields, wraps: ownerWraps(lia.email), blocks }))).toEqual({ status: 409, error: "already-sealed" });
    expect(await errorOf(await call("legacy", "GET", tokens.lia, { id }))).toEqual({ status: 409, error: "already-sealed" });
    const listed = (await (await call("list", "GET", tokens.lia)).json()) as { ids: string[] };
    expect(listed.ids).not.toContain(id);
  });

  it("writes nothing when any part is refused", async () => {
    const id = await fullMeeting(lia, { visibility: "people" });
    const legacy = await legacyOf(id);
    const blocks = [{ minute: 0, sealed: sealed() }];
    expect(await errorOf(await call("convert", "POST", tokens.lia, { id }, { revision: legacy.revision, wraps: [wrap(lia.email, "owner")], blocks }))).toEqual({ status: 400, error: "owner-wraps-required" });
    expect(await errorOf(await call("convert", "POST", tokens.lia, { id }, { revision: legacy.revision, wraps: [...ownerWraps(lia.email), wrap(caio.email, "summary", 2)], blocks }))).toEqual({ status: 403, error: "forbidden" });
    expect(await errorOf(await call("convert", "POST", tokens.lia, { id }, { revision: legacy.revision, wraps: ownerWraps(lia.email), blocks: [{ minute: 0, sealed: "texto" }] }))).toEqual({ status: 400, error: "not-sealed" });
    expect(await errorOf(await call("convert", "POST", tokens.caio, { id }, { revision: legacy.revision, wraps: ownerWraps(caio.email), blocks }))).toEqual({ status: 403, error: "forbidden" });
    const rows = await database.pool.query("SELECT (SELECT count(*)::int FROM meeting_e2e WHERE meeting_id = $1) AS heads, (SELECT count(*)::int FROM meeting_key_wraps WHERE meeting_id = $1) AS wraps, (SELECT count(*)::int FROM meeting_transcript_blocks WHERE meeting_id = $1) AS blocks", [id]);
    expect(rows.rows[0]).toEqual({ heads: 0, wraps: 0, blocks: 0 });
  });

  it("asks the app to read again when the meeting changed after it was read", async () => {
    const id = await fullMeeting(lia);
    const legacy = await legacyOf(id);
    await line(id, 90_000, "Caio Tavares", "Uma última coisa.");
    expect(await errorOf(await call("convert", "POST", tokens.lia, { id }, { revision: legacy.revision, wraps: ownerWraps(lia.email) }))).toEqual({ status: 409, error: "changed" });
    const fresh = await legacyOf(id);
    expect(fresh.revision).not.toBe(legacy.revision);
    expect(fresh.blocks.map((block) => block.minute)).toEqual([0, 1]);
    expect((await call("convert", "POST", tokens.lia, { id }, { revision: fresh.revision, wraps: ownerWraps(lia.email) })).status).toBe(200);
  });
});
