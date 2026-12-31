import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { shareKeyStates } from "@/lib/e2e-sharing";
import { newMeetingId } from "@/lib/ids";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Pending = { meetingId: string; shareTranscript: boolean; ownWraps: { kind: string; keyVersion: number; wrap: string }[]; recipients: { email: string; keyVersion: number; kinds: string[] }[]; team: unknown };

const BASE = "http://aveia.test";

const MODULES = {
  pending: () => import("@/app/api/app/e2e/pending-wraps/route"),
  sealed: () => import("@/app/api/app/e2e/meetings/[id]/route"),
  share: () => import("@/app/api/app/meetings/[id]/share/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, params: Record<string, string> = {}, body?: unknown): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler;
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  return handler(new Request(`${BASE}/api/app/${name}`, init), { params: Promise.resolve(params) });
}

function sealed(): string {
  return `e2e:v1:${randomBytes(64).toString("base64url")}`;
}

function wrap(email: string, kind: string, keyVersion = 1): Record<string, unknown> {
  return { email, kind, keyVersion, wrap: randomBytes(80).toString("base64url") };
}

describe.skipIf(!hasTestDatabase)("the owner's app learns who still waits for the keys of a shared meeting", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let bia: Person;
  let rui: Person;
  let ana: Person;
  const tokens = { lia: "", caio: "", bia: "", rui: "", ana: "" };
  const previousEnv = { ...process.env };

  async function addKey(person: Person, version = 1): Promise<void> {
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, $2, $3, $4)", [person.id, version, randomBytes(64), randomBytes(64)]);
  }

  async function sealedMeeting(owner: Person, visibility: string, extra: { folderId?: string; shareTranscript?: boolean } = {}): Promise<string> {
    const id = newMeetingId();
    await database.pool.query(
      "INSERT INTO meetings (id, owner_id, state, source, visibility, folder_id, share_transcript) VALUES ($1, $2, 'ready', 'audio', $3, $4, $5)",
      [id, owner.id, visibility, extra.folderId ?? null, extra.shareTranscript ?? true],
    );
    const saved = await call("sealed", "PUT", tokens.lia, { id }, { fields: { title: sealed() }, wraps: ["owner", "summary", "transcript"].map((kind) => wrap(owner.email, kind)) });
    expect(saved.status).toBe(200);
    return id;
  }

  async function pending(token = tokens.lia): Promise<Pending[]> {
    const response = await call("pending", "GET", token);
    expect(response.status).toBe(200);
    return ((await response.json()) as { items: Pending[] }).items;
  }

  async function wrapsOf(meetingId: string): Promise<string[]> {
    const result = await database.pool.query<{ email: string; kind: string }>(
      "SELECT u.email, w.kind FROM meeting_key_wraps w JOIN users u ON u.id = w.user_id WHERE w.meeting_id = $1 ORDER BY u.email, w.kind",
      [meetingId],
    );
    return result.rows.map((row) => `${row.email.split("@")[0]}/${row.kind}`);
  }

  async function team(name: string, members: Person[], isPublic = false): Promise<string> {
    const folder = await database.pool.query<{ id: string }>("INSERT INTO folders (name, created_by, is_public) VALUES ($1, $2, $3) RETURNING id", [name, lia.id, isPublic]);
    const folderId = folder.rows[0]!.id;
    for (const member of members) await database.pool.query("INSERT INTO folder_members (folder_id, user_id) VALUES ($1, $2)", [folderId, member.id]);
    return folderId;
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    bia = await insertUser(database.pool, "bia.nunes@exemplo.com", "Bia Nunes");
    rui = await insertUser(database.pool, "rui.prado@exemplo.com", "Rui Prado");
    ana = await insertUser(database.pool, "ana.lobo@exemplo.com", "Ana Lobo");
    for (const [name, person] of Object.entries({ lia, caio, bia, rui, ana })) {
      tokens[name as keyof typeof tokens] = (await createDeviceToken(database.pool, person.id, `Mac de ${person.name}`, "app")).token;
    }
    await addKey(lia);
    await addKey(caio);
    await addKey(caio, 2);
    await addKey(bia);
    await addKey(ana);
  });

  beforeEach(async () => {
    process.env.AVEIA_E2E = "on";
    await database.pool.query("DELETE FROM meetings");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("hides the list while the flag is off", async () => {
    process.env.AVEIA_E2E = "off";
    expect((await call("pending", "GET", tokens.lia)).status).toBe(404);
  });

  it("lists each shared person with a key, on the current key, and only the parts the owner shares", async () => {
    const withTranscript = await sealedMeeting(lia, "people");
    const summaryOnly = await sealedMeeting(lia, "people", { shareTranscript: false });
    await database.pool.query("INSERT INTO meeting_shares (meeting_id, email) VALUES ($1, $3), ($1, $4), ($2, $3)", [withTranscript, summaryOnly, caio.email, rui.email]);
    const items = await pending();
    expect(items.find((item) => item.meetingId === withTranscript)).toEqual({
      meetingId: withTranscript,
      shareTranscript: true,
      ownWraps: [expect.objectContaining({ kind: "summary", keyVersion: 1 }), expect.objectContaining({ kind: "transcript", keyVersion: 1 })],
      recipients: [{ email: caio.email, keyVersion: 2, kinds: ["summary", "transcript"], recorded: false }],
      team: null,
    });
    expect(items.find((item) => item.meetingId === summaryOnly)?.recipients).toEqual([{ email: caio.email, keyVersion: 2, kinds: ["summary"], recorded: false }]);
    expect(await pending(tokens.caio)).toEqual([]);
  });

  it("drops a person from the list once the owner's app wraps for their current key, and brings them back after a key change", async () => {
    const id = await sealedMeeting(lia, "people", { shareTranscript: false });
    await database.pool.query("INSERT INTO meeting_shares (meeting_id, email) VALUES ($1, $2)", [id, ana.email]);
    expect((await call("sealed", "PUT", tokens.lia, { id }, { wraps: [wrap(ana.email, "summary")] })).status).toBe(200);
    expect(await pending()).toEqual([]);
    await addKey(ana, 2);
    expect((await pending())[0]?.recipients).toEqual([{ email: ana.email, keyVersion: 2, kinds: ["summary"], recorded: false }]);
  });

  it("tells the phone who already opens the meeting, who waits for the owner's computer and who never made a key", async () => {
    const id = await sealedMeeting(lia, "people", { shareTranscript: false });
    await database.pool.query("INSERT INTO meeting_shares (meeting_id, email) VALUES ($1, $2), ($1, $3), ($1, $4), ($1, 'sem.conta@exemplo.com')", [id, caio.email, bia.email, rui.email]);
    expect((await call("sealed", "PUT", tokens.lia, { id }, { wraps: [wrap(bia.email, "summary")] })).status).toBe(200);
    expect(Object.fromEntries(await shareKeyStates(database.pool, id))).toEqual({
      [caio.email]: "waits-computer",
      [bia.email]: "opens",
      [rui.email]: "never-signed-in",
      "sem.conta@exemplo.com": "never-signed-in",
    });
    expect((await call("sealed", "PUT", tokens.lia, { id }, { wraps: [wrap(caio.email, "summary", 2)] })).status).toBe(200);
    expect((await shareKeyStates(database.pool, id)).get(caio.email)).toBe("opens");
  });

  it("leaves meetings of closed and open teams to the team key", async () => {
    await sealedMeeting(lia, "folder", { folderId: await team("Time do piloto", [lia, bia]) });
    await sealedMeeting(lia, "folder", { folderId: await team("Time aberto", [lia], true) });
    expect(await pending()).toEqual([]);
  });

  it("ignores meetings that are not sealed yet, are in the trash or belong to someone else", async () => {
    const id = newMeetingId();
    await database.pool.query("INSERT INTO meetings (id, owner_id, state, source, visibility) VALUES ($1, $2, 'ready', 'audio', 'people')", [id, lia.id]);
    await database.pool.query("INSERT INTO meeting_shares (meeting_id, email) VALUES ($1, $2)", [id, bia.email]);
    const trashed = await sealedMeeting(lia, "people");
    await database.pool.query("INSERT INTO meeting_shares (meeting_id, email) VALUES ($1, $2)", [trashed, bia.email]);
    await database.pool.query("UPDATE meetings SET deleted_at = now() WHERE id = $1", [trashed]);
    expect(await pending()).toEqual([]);
    expect(await pending(tokens.bia)).toEqual([]);
  });

  it("answers a share change with the wraps the app owes and removes the keys of whoever lost access", async () => {
    const closed = await team("Time do piloto", [lia, bia]);
    const id = await sealedMeeting(lia, "folder", { folderId: closed });
    expect((await call("sealed", "PUT", tokens.lia, { id }, { wraps: [wrap(bia.email, "summary"), wrap(bia.email, "transcript")] })).status).toBe(200);
    const shared = await call("share", "PUT", tokens.lia, { id }, { visibility: "people", emails: [caio.email], shareTranscript: false });
    expect(shared.status).toBe(200);
    expect(await shared.json()).toEqual({ ok: true, pendingWraps: [{ meetingId: id, shareTranscript: false, ownWraps: expect.any(Array), recipients: [{ email: caio.email, keyVersion: 2, kinds: ["summary"], recorded: false }], team: null }] });
    expect(await wrapsOf(id)).toEqual(["lia.moreira/owner", "lia.moreira/summary", "lia.moreira/transcript"]);
    expect((await call("sealed", "PUT", tokens.lia, { id }, { wraps: [wrap(caio.email, "summary", 2)] })).status).toBe(200);
    expect((await call("share", "PUT", tokens.lia, { id }, { visibility: "people", emails: [caio.email], shareTranscript: false })).status).toBe(200);
    expect(await wrapsOf(id)).toContain("caio.tavares/summary");
    expect((await call("share", "PUT", tokens.lia, { id }, { visibility: "private" })).status).toBe(200);
    expect(await wrapsOf(id)).toEqual(["lia.moreira/owner", "lia.moreira/summary", "lia.moreira/transcript"]);
  });

  it("hands the link key to whoever opens a link meeting and drops it when the link closes", async () => {
    const id = await sealedMeeting(lia, "link", { shareTranscript: false });
    expect((await call("sealed", "PUT", tokens.lia, { id }, { linkWraps: [{ kind: "transcript", sealed: sealed() }] })).status).toBe(403);
    expect((await call("sealed", "PUT", tokens.lia, { id }, { linkWraps: [{ kind: "summary", sealed: "plain" }] })).status).toBe(400);
    const key = sealed();
    expect((await call("sealed", "PUT", tokens.lia, { id }, { linkWraps: [{ kind: "summary", sealed: key }] })).status).toBe(200);
    const opened = await call("sealed", "GET", tokens.caio, { id });
    expect(opened.status).toBe(200);
    const meeting = ((await opened.json()) as { meeting: { fields: Record<string, string>; wraps: unknown[]; linkWraps: { kind: string; sealed: string }[] } }).meeting;
    expect(meeting.linkWraps).toEqual([{ kind: "summary", sealed: key }]);
    expect(meeting.wraps).toEqual([]);
    expect(Object.keys(meeting.fields)).toEqual(["title"]);
    expect((await call("share", "PUT", tokens.lia, { id }, { visibility: "private" })).status).toBe(200);
    expect((await call("sealed", "GET", tokens.caio, { id })).status).toBe(404);
    const left = await database.pool.query("SELECT 1 FROM meeting_link_wraps WHERE meeting_id = $1", [id]);
    expect(left.rows).toHaveLength(0);
    expect((await call("sealed", "PUT", tokens.lia, { id }, { linkWraps: [{ kind: "summary", sealed: sealed() }] })).status).toBe(403);
  });

  it("removes the meeting keys of someone who leaves the team", async () => {
    const closed = await team("Time do piloto", [lia, bia]);
    const id = await sealedMeeting(lia, "folder", { folderId: closed });
    expect((await call("sealed", "PUT", tokens.lia, { id }, { wraps: [wrap(bia.email, "summary")] })).status).toBe(200);
    const { removeFolderMember } = await import("@/lib/folders");
    await removeFolderMember(database.pool, closed, bia, bia.id);
    expect(await wrapsOf(id)).toEqual(["lia.moreira/owner", "lia.moreira/summary", "lia.moreira/transcript"]);
  });

  it("leaves the share answer as it was for accounts outside the end-to-end rollout", async () => {
    process.env.AVEIA_E2E = "off";
    const id = newMeetingId();
    await database.pool.query("INSERT INTO meetings (id, owner_id, state, source, visibility) VALUES ($1, $2, 'ready', 'audio', 'private')", [id, lia.id]);
    const shared = await call("share", "PUT", tokens.lia, { id }, { visibility: "people", emails: [caio.email] });
    expect(await shared.json()).toEqual({ ok: true });
  });
});
