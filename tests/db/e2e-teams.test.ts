import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { newMeetingId } from "@/lib/ids";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Team = {
  folderId: string;
  name: string;
  keys: { version: number; creator: { email: string; keyVersion: number; publicIdentity: string } }[];
  myReleases: { version: number; userKeyVersion: number; releaser: { email: string; keyVersion: number } }[];
  waiting: { email: string; keyVersion: number; invitedBy: string | null }[];
  holders: string[];
};

const BASE = "http://aveia.test";

const MODULES = {
  teams: () => import("@/app/api/app/e2e/teams/route"),
  keys: () => import("@/app/api/app/e2e/teams/[id]/keys/route"),
  releases: () => import("@/app/api/app/e2e/teams/[id]/keys/[version]/releases/route"),
  sealed: () => import("@/app/api/app/e2e/meetings/[id]/route"),
  list: () => import("@/app/api/app/e2e/meetings/route"),
  pending: () => import("@/app/api/app/e2e/pending-wraps/route"),
  share: () => import("@/app/api/app/meetings/[id]/share/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, params: Record<string, string> = {}, body?: unknown): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler;
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  return handler(new Request(`${BASE}/api/app/${name}`, init), { params: Promise.resolve(params) });
}

function bytes(size: number): string {
  return randomBytes(size).toString("base64url");
}

function release(email: string, userKeyVersion = 1): Record<string, unknown> {
  return { email, userKeyVersion, wrap: bytes(80), signature: bytes(64) };
}

function creation(version: number, releases: Record<string, unknown>[], creatorKeyVersion = 1): Record<string, unknown> {
  return { version, publicKey: bytes(32), creatorKeyVersion, certificate: bytes(64), releases };
}

async function errorOf(response: Response): Promise<{ status: number; error: string }> {
  return { status: response.status, error: ((await response.json()) as { error: string }).error };
}

describe.skipIf(!hasTestDatabase)("a team key reaches a newcomer only through a member's app", () => {
  let database: TestDatabase;
  let marina: Person;
  let rafael: Person;
  let gabriela: Person;
  let otto: Person;
  const tokens = { marina: "", rafael: "", gabriela: "", otto: "" };
  const previousEnv = { ...process.env };

  async function addKey(person: Person, version = 1): Promise<void> {
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, $2, $3, $4)", [person.id, version, randomBytes(64), randomBytes(64)]);
  }

  async function team(name: string, members: Person[], addedBy: Person | null = null): Promise<string> {
    const folder = await database.pool.query<{ id: string }>("INSERT INTO folders (name, created_by) VALUES ($1, $2) RETURNING id", [name, marina.id]);
    const folderId = folder.rows[0]!.id;
    for (const member of members) await database.pool.query("INSERT INTO folder_members (folder_id, user_id, added_by) VALUES ($1, $2, $3)", [folderId, member.id, addedBy?.id ?? null]);
    return folderId;
  }

  async function teamsOf(token: string): Promise<Team[]> {
    const response = await call("teams", "GET", token);
    expect(response.status).toBe(200);
    return ((await response.json()) as { teams: Team[] }).teams;
  }

  async function sealedMeeting(folderId: string, shareTranscript = true): Promise<string> {
    const id = newMeetingId();
    await database.pool.query("INSERT INTO meetings (id, owner_id, state, source, visibility, folder_id, share_transcript) VALUES ($1, $2, 'ready', 'audio', 'folder', $3, $4)", [id, marina.id, folderId, shareTranscript]);
    const wraps = ["owner", "summary", "transcript"].map((kind) => ({ email: marina.email, kind, keyVersion: 1, wrap: bytes(80) }));
    expect((await call("sealed", "PUT", tokens.marina, { id }, { fields: { title: `e2e:v1:${bytes(64)}` }, wraps })).status).toBe(200);
    return id;
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    marina = await insertUser(database.pool, "marina.souza@exemplo.com", "Marina Souza");
    rafael = await insertUser(database.pool, "rafael.lima@exemplo.com", "Rafael Lima");
    gabriela = await insertUser(database.pool, "gabriela.reis@exemplo.com", "Gabriela Reis");
    otto = await insertUser(database.pool, "otto.mendes@exemplo.com", "Otto Mendes");
    for (const [name, person] of Object.entries({ marina, rafael, gabriela, otto })) {
      tokens[name as keyof typeof tokens] = (await createDeviceToken(database.pool, person.id, `Mac de ${person.name}`, "app")).token;
    }
    await addKey(marina);
    await addKey(rafael);
    await addKey(gabriela);
  });

  beforeEach(() => {
    process.env.AVEIA_E2E = "on";
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("hides the team routes while the flag is off", async () => {
    process.env.AVEIA_E2E = "off";
    const folderId = await team("Produto fora", [marina]);
    expect((await call("teams", "GET", tokens.marina)).status).toBe(404);
    expect((await call("keys", "POST", tokens.marina, { id: folderId }, creation(1, [release(marina.email)]))).status).toBe(404);
  });

  it("creates the first key with the creator's own release and lists who still waits", async () => {
    const folderId = await team("Produto", [marina, rafael, otto], gabriela);
    expect(await errorOf(await call("keys", "POST", tokens.otto, { id: folderId }, creation(1, [release(otto.email)])))).toEqual({ status: 409, error: "no-key" });
    expect(await errorOf(await call("keys", "POST", tokens.marina, { id: folderId }, creation(1, [release(rafael.email)])))).toEqual({ status: 400, error: "creator-release-required" });
    expect(await errorOf(await call("keys", "POST", tokens.marina, { id: folderId }, creation(2, [release(marina.email)])))).toEqual({ status: 409, error: "team-key-exists" });
    expect(await errorOf(await call("keys", "POST", tokens.gabriela, { id: folderId }, creation(1, [release(gabriela.email)])))).toEqual({ status: 403, error: "forbidden" });
    expect((await call("keys", "POST", tokens.marina, { id: folderId }, creation(1, [release(marina.email)]))).status).toBe(200);
    expect(await errorOf(await call("keys", "POST", tokens.rafael, { id: folderId }, creation(1, [release(rafael.email)])))).toEqual({ status: 409, error: "team-key-exists" });
    const [produto] = (await teamsOf(tokens.marina)).filter((found) => found.folderId === folderId);
    expect(produto?.keys).toEqual([expect.objectContaining({ version: 1, creator: expect.objectContaining({ email: marina.email, keyVersion: 1 }) })]);
    expect(produto?.keys[0]?.creator.publicIdentity).toHaveLength(86);
    expect(produto?.myReleases).toEqual([expect.objectContaining({ version: 1, userKeyVersion: 1, releaser: expect.objectContaining({ email: marina.email, keyVersion: 1 }) })]);
    expect(produto?.waiting).toEqual([expect.objectContaining({ email: rafael.email, keyVersion: 1, invitedBy: "Gabriela Reis" })]);
    expect(produto?.holders).toEqual([]);
    expect((await teamsOf(tokens.rafael)).find((found) => found.folderId === folderId)?.holders).toEqual([marina.email]);
  });

  it("lets only a member who holds the key release it, and only to a member with a current key", async () => {
    const folderId = await team("Comercial", [marina, rafael]);
    expect((await call("keys", "POST", tokens.marina, { id: folderId }, creation(1, [release(marina.email)]))).status).toBe(200);
    const releases = (token: string, body: unknown, version = "1") => call("releases", "PUT", token, { id: folderId, version }, body);
    expect(await errorOf(await releases(tokens.rafael, { releaserKeyVersion: 1, releases: [release(rafael.email)] }))).toEqual({ status: 403, error: "forbidden" });
    expect(await errorOf(await releases(tokens.marina, { releaserKeyVersion: 1, releases: [release(gabriela.email)] }))).toEqual({ status: 403, error: "forbidden" });
    expect(await errorOf(await releases(tokens.marina, { releaserKeyVersion: 1, releases: [release(rafael.email, 2)] }))).toEqual({ status: 409, error: "stale-key" });
    expect(await errorOf(await releases(tokens.marina, { releaserKeyVersion: 2, releases: [release(rafael.email)] }))).toEqual({ status: 409, error: "stale-key" });
    expect((await releases(tokens.marina, { releaserKeyVersion: 1, releases: [release(rafael.email)] })).status).toBe(200);
    const [comercial] = (await teamsOf(tokens.rafael)).filter((found) => found.folderId === folderId);
    expect(comercial?.myReleases).toEqual([expect.objectContaining({ version: 1, releaser: expect.objectContaining({ email: marina.email }) })]);
    expect((await teamsOf(tokens.marina)).find((found) => found.folderId === folderId)?.waiting).toEqual([]);
  });

  it("opens a team meeting for a member through the team wrap and forgets it when the meeting leaves the team", async () => {
    const folderId = await team("Design", [marina, rafael]);
    expect((await call("keys", "POST", tokens.marina, { id: folderId }, creation(1, [release(marina.email)]))).status).toBe(200);
    const id = await sealedMeeting(folderId, false);
    const pending = ((await (await call("pending", "GET", tokens.marina)).json()) as { items: { meetingId: string; team: unknown }[] }).items;
    expect(pending.find((item) => item.meetingId === id)?.team).toEqual({ folderId, teamKeyVersion: 1, kinds: ["summary"] });
    expect(await errorOf(await call("sealed", "PUT", tokens.marina, { id }, { teamWraps: [{ kind: "transcript", teamKeyVersion: 1, wrap: bytes(80) }] }))).toEqual({ status: 403, error: "forbidden" });
    expect(await errorOf(await call("sealed", "PUT", tokens.marina, { id }, { teamWraps: [{ kind: "summary", teamKeyVersion: 2, wrap: bytes(80) }] }))).toEqual({ status: 409, error: "stale-team-key" });
    expect((await call("sealed", "PUT", tokens.marina, { id }, { teamWraps: [{ kind: "summary", teamKeyVersion: 1, wrap: bytes(80) }] })).status).toBe(200);
    expect((await call("sealed", "GET", tokens.rafael, { id })).status).toBe(404);
    expect((await call("releases", "PUT", tokens.marina, { id: folderId, version: "1" }, { releaserKeyVersion: 1, releases: [release(rafael.email)] })).status).toBe(200);
    const read = (await (await call("sealed", "GET", tokens.rafael, { id })).json()) as { meeting: { wraps: unknown[]; teamWraps: { kind: string; folderId: string; teamKeyVersion: number }[]; fields: Record<string, string> } };
    expect(read.meeting.wraps).toEqual([]);
    expect(read.meeting.teamWraps).toEqual([expect.objectContaining({ kind: "summary", folderId, teamKeyVersion: 1 })]);
    expect(Object.keys(read.meeting.fields)).toEqual(["title"]);
    expect((await call("share", "PUT", tokens.marina, { id }, { visibility: "private" })).status).toBe(200);
    expect((await database.pool.query("SELECT 1 FROM meeting_team_wraps WHERE meeting_id = $1", [id])).rows).toHaveLength(0);
  });

  it("takes the team key away from someone who leaves the team", async () => {
    const folderId = await team("Gente", [marina, rafael]);
    expect((await call("keys", "POST", tokens.marina, { id: folderId }, creation(1, [release(marina.email), release(rafael.email)]))).status).toBe(200);
    const { removeFolderMember } = await import("@/lib/folders");
    await removeFolderMember(database.pool, folderId, rafael, rafael.id);
    const left = await database.pool.query("SELECT 1 FROM team_key_wraps WHERE folder_id = $1 AND user_id = $2", [folderId, rafael.id]);
    expect(left.rows).toHaveLength(0);
    expect((await teamsOf(tokens.rafael)).find((found) => found.folderId === folderId)).toBeUndefined();
  });

  it("lists a team meeting with the personal wrap first, the team wrap otherwise, and leaves it out for an old team key", async () => {
    const list = async (token: string, ids: string[]) => {
      const handler = ((await MODULES.list()) as Record<string, unknown>).GET as Handler;
      const query = ids.map((id) => `ids=${id}`).join("&");
      const response = await handler(new Request(`${BASE}/api/app/e2e/meetings?${query}`, { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({}) });
      expect(response.status).toBe(200);
      return ((await response.json()) as { meetings: { id: string; wrap: { keyVersion: number } | null; teamWrap: { folderId: string; teamKeyVersion: number } | null }[] }).meetings;
    };
    const folderId = await team("Lista", [marina, rafael, gabriela]);
    expect((await call("keys", "POST", tokens.marina, { id: folderId }, creation(1, [release(marina.email), release(rafael.email)]))).status).toBe(200);
    const id = await sealedMeeting(folderId, true);
    expect((await call("sealed", "PUT", tokens.marina, { id }, { teamWraps: [{ kind: "summary", teamKeyVersion: 1, wrap: bytes(80) }, { kind: "transcript", teamKeyVersion: 1, wrap: bytes(80) }] })).status).toBe(200);
    expect(await list(tokens.marina, [id])).toEqual([expect.objectContaining({ id, wrap: expect.objectContaining({ keyVersion: 1 }), teamWrap: null })]);
    expect(await list(tokens.rafael, [id])).toEqual([expect.objectContaining({ id, wrap: null, teamWrap: expect.objectContaining({ folderId, teamKeyVersion: 1 }) })]);
    expect(await list(tokens.gabriela, [id])).toEqual([]);
    expect((await call("keys", "POST", tokens.marina, { id: folderId }, creation(2, [release(marina.email), release(gabriela.email)]))).status).toBe(200);
    expect(await list(tokens.gabriela, [id])).toEqual([]);
  });

  it("does not open a public team meeting through a team key someone kept after leaving", async () => {
    const folderId = await team("Aberto", [marina, rafael]);
    await database.pool.query("UPDATE folders SET is_public = true WHERE id = $1", [folderId]);
    expect((await call("keys", "POST", tokens.marina, { id: folderId }, creation(1, [release(marina.email), release(rafael.email)]))).status).toBe(200);
    const id = await sealedMeeting(folderId, false);
    expect((await call("sealed", "PUT", tokens.marina, { id }, { teamWraps: [{ kind: "summary", teamKeyVersion: 1, wrap: bytes(80) }] })).status).toBe(200);
    expect((await call("sealed", "GET", tokens.rafael, { id })).status).toBe(200);
    await database.pool.query("UPDATE folder_members SET removed_at = now() WHERE folder_id = $1 AND user_id = $2", [folderId, rafael.id]);
    expect((await database.pool.query("SELECT 1 FROM team_key_wraps WHERE folder_id = $1 AND user_id = $2", [folderId, rafael.id])).rows).toHaveLength(1);
    expect((await call("sealed", "GET", tokens.rafael, { id })).status).toBe(404);
  });
});
