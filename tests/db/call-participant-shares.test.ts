import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { newMeetingId } from "@/lib/ids";
import { readMeetingAs } from "@/lib/meetings";
import { PARTICIPANT_ADDS_PEOPLE_ONLY, PARTICIPANT_REMOVES_OWN_ONLY } from "@/lib/meeting-shares";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string; token: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Pending = { meetingId: string; ownWraps: { kind: string }[]; recipients: { email: string; kinds: string[] }[]; team: unknown };

const BASE = "http://aveia.test";
const DOMAINS = ["exemplo.com"];

const MODULES = {
  pending: () => import("@/app/api/app/e2e/pending-wraps/route"),
  sealed: () => import("@/app/api/app/e2e/meetings/[id]/route"),
  share: () => import("@/app/api/app/meetings/[id]/share/route"),
  note: () => import("@/app/api/app/meetings/[id]/note/route"),
  meeting: () => import("@/app/api/app/meetings/[id]/route"),
  feed: () => import("@/app/api/app/feed/route"),
  regenerate: () => import("@/app/api/app/meetings/[id]/regenerate/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, who: Person, params: Record<string, string> = {}, body?: unknown, query = ""): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler;
  const init: RequestInit = { method, headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  return handler(new Request(`${BASE}/api/app/${name}${query}`, init), { params: Promise.resolve(params) });
}

const sealedText = () => `e2e:v1:${randomBytes(64).toString("base64url")}`;
const wrap = (email: string, kind: string, keyVersion = 1) => ({ email, kind, keyVersion, wrap: randomBytes(80).toString("base64url") });

describe.skipIf(!hasTestDatabase)("who took part in the call acts on the one meeting like the owner", () => {
  let database: TestDatabase;
  let lia: Person;
  let bia: Person;
  let caio: Person;
  let rui: Person;
  let dani: Person;
  const previousEnv = { ...process.env };

  const person = async (email: string, name: string): Promise<Person> => {
    const user = await insertUser(database.pool, email, name);
    const token = (await createDeviceToken(database.pool, user.id, `Mac de ${name}`, "app")).token;
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [user.id, randomBytes(64), randomBytes(64)]);
    return { ...user, token };
  };

  async function oneMeeting(options: { sealed?: boolean } = {}): Promise<string> {
    const chosen = newMeetingId();
    await database.pool.query("INSERT INTO meetings (id, owner_id, state, source, visibility, share_transcript, title) VALUES ($1, $2, 'ready', 'app', 'people', true, 'Planejamento')", [chosen, lia.id]);
    const copy = newMeetingId();
    await database.pool.query(
      "INSERT INTO meetings (id, owner_id, state, source, visibility, capture_of, merged_into, deleted_at) VALUES ($1, $2, 'ready', 'app', 'private', $3, $3, now())",
      [copy, bia.id, chosen],
    );
    await database.pool.query("INSERT INTO meeting_participants (meeting_id, email, name) VALUES ($1, $2, 'Caio Tavares')", [copy, caio.email]);
    await database.pool.query("INSERT INTO meeting_shares (meeting_id, email, shared_by) VALUES ($1, $2, $5), ($1, $3, $5), ($1, $4, $5)", [chosen, bia.email, caio.email, rui.email, lia.id]);
    if (options.sealed !== false) {
      const kinds = ["summary", "transcript"];
      const saved = await call("sealed", "PUT", lia, { id: chosen }, {
        fields: { title: sealedText() },
        wraps: [...["owner", ...kinds].map((kind) => wrap(lia.email, kind)), ...[bia, caio, rui].flatMap((one) => kinds.map((kind) => wrap(one.email, kind)))],
      });
      expect(saved.status).toBe(200);
    }
    return chosen;
  }

  const nameOf = (id: string | null) => [lia, bia, caio, rui, dani].find((one) => one.id === id)?.email.split(".")[0] ?? "?";

  async function shares(meetingId: string): Promise<string[]> {
    const result = await database.pool.query<{ email: string; shared_by: string | null }>("SELECT email, shared_by FROM meeting_shares WHERE meeting_id = $1 ORDER BY email", [meetingId]);
    return result.rows.map((row) => `${row.email.split(/[.@]/)[0]}<${nameOf(row.shared_by)}`);
  }

  async function wrapsOf(meetingId: string): Promise<string[]> {
    const result = await database.pool.query<{ email: string; kind: string }>(
      "SELECT u.email, w.kind FROM meeting_key_wraps w JOIN users u ON u.id = w.user_id WHERE w.meeting_id = $1 ORDER BY u.email, w.kind",
      [meetingId],
    );
    return result.rows.map((row) => `${row.email.split(/[.@]/)[0]}/${row.kind}`);
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = DOMAINS.join(",");
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await person("lia.moreira@exemplo.com", "Lia Moreira");
    bia = await person("bia.nunes@exemplo.com", "Bia Nunes");
    caio = await person("caio.tavares@exemplo.com", "Caio Tavares");
    rui = await person("rui.prado@exemplo.com", "Rui Prado");
    dani = await person("dani.lopes@exemplo.com", "Dani Lopes");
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

  it("gives who recorded and who was invited the owner's actions, and keeps who got it by hand as before", async () => {
    const chosen = await oneMeeting();
    expect((await readMeetingAs(database.pool, chosen, bia, DOMAINS))?.access).toMatchObject({ role: "people", canShare: true, canEdit: true, canReadOwnerNotes: false });
    expect((await readMeetingAs(database.pool, chosen, caio, DOMAINS))?.access).toMatchObject({ role: "people", canShare: true, canEdit: true, canReadOwnerNotes: false });
    expect((await readMeetingAs(database.pool, chosen, rui, DOMAINS))?.access).toMatchObject({ role: "people", canShare: false, canEdit: false });
    expect((await readMeetingAs(database.pool, chosen, lia, DOMAINS))?.access).toMatchObject({ role: "owner", canShare: true, canEdit: true });
    const refused = await call("share", "PUT", rui, { id: chosen }, { visibility: "people", emails: [bia.email, caio.email, rui.email, dani.email] });
    expect(refused.status).toBe(403);
    expect(await shares(chosen)).toEqual(["bia<lia", "caio<lia", "rui<lia"]);
  });

  it("lets who was invited add people and hand them the keys they hold, without touching the owner's keys", async () => {
    const chosen = await oneMeeting();
    const answer = await call("share", "PUT", caio, { id: chosen }, { visibility: "people", emails: [bia.email, caio.email, rui.email, dani.email] });
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as { pendingWraps: Pending[] };
    expect(await shares(chosen)).toEqual(["bia<lia", "caio<lia", "dani<caio", "rui<lia"]);
    expect(body.pendingWraps).toHaveLength(1);
    expect(body.pendingWraps[0]!.recipients).toEqual([{ email: dani.email, keyVersion: 1, kinds: ["summary", "transcript"], recorded: false }]);
    expect(body.pendingWraps[0]!.ownWraps.map((own) => own.kind)).toEqual(["summary", "transcript"]);
    expect(body.pendingWraps[0]!.team).toBeNull();
    for (const one of [bia, caio]) {
      const pending = (await (await call("pending", "GET", one)).json()) as { items: Pending[] };
      expect(pending.items.map((item) => item.meetingId)).toEqual([chosen]);
    }
    expect((await (await call("pending", "GET", rui)).json()) as { items: Pending[] }).toEqual({ items: [] });
    const saved = await call("sealed", "PUT", caio, { id: chosen }, { wraps: [wrap(dani.email, "summary"), wrap(dani.email, "transcript")] });
    expect(saved.status).toBe(200);
    expect(await wrapsOf(chosen)).toEqual([
      "bia/summary", "bia/transcript", "caio/summary", "caio/transcript", "dani/summary", "dani/transcript", "lia/owner", "lia/summary", "lia/transcript", "rui/summary", "rui/transcript",
    ]);
    expect((await (await call("pending", "GET", bia)).json()) as { items: Pending[] }).toEqual({ items: [] });
    expect((await readMeetingAs(database.pool, chosen, dani, DOMAINS))?.access).toMatchObject({ role: "people", canShare: false, canEdit: false });
  });

  it("lets a participant seal the title and the parts they hold, never the owner's notes, the people of the call or a key the owner keeps", async () => {
    const chosen = await oneMeeting();
    const before = await database.pool.query<{ wrap: Buffer }>("SELECT wrap FROM meeting_key_wraps WHERE meeting_id = $1 AND user_id = $2 AND kind = 'summary'", [chosen, rui.id]);
    expect((await call("sealed", "PUT", bia, { id: chosen }, { fields: { title: sealedText(), summary: sealedText(), speakers: sealedText() }, wraps: [] })).status).toBe(200);
    for (const field of ["ownerNotes", "participants", "linkSecret"]) {
      expect((await call("sealed", "PUT", bia, { id: chosen }, { fields: { [field]: sealedText() }, wraps: [] })).status).toBe(403);
    }
    expect((await call("sealed", "PUT", rui, { id: chosen }, { fields: { title: sealedText() }, wraps: [] })).status).toBe(403);
    expect((await call("sealed", "PUT", bia, { id: chosen }, { wraps: [wrap(lia.email, "summary")] })).status).toBe(403);
    expect((await call("sealed", "PUT", bia, { id: chosen }, { wraps: [wrap(caio.email, "owner")] })).status).toBe(403);
    expect((await call("sealed", "PUT", bia, { id: chosen }, { wraps: [wrap(dani.email, "summary")] })).status).toBe(403);
    expect((await call("sealed", "PUT", rui, { id: chosen }, { wraps: [wrap(bia.email, "summary")] })).status).toBe(403);
    expect((await call("sealed", "PUT", bia, { id: chosen }, { wraps: [wrap(rui.email, "summary")] })).status).toBe(200);
    const after = await database.pool.query<{ wrap: Buffer }>("SELECT wrap FROM meeting_key_wraps WHERE meeting_id = $1 AND user_id = $2 AND kind = 'summary'", [chosen, rui.id]);
    expect(after.rows[0]!.wrap.equals(before.rows[0]!.wrap)).toBe(true);
  });

  it("removes only the people a participant added, never changes who sees nor deletes", async () => {
    const chosen = await oneMeeting();
    expect((await call("share", "PUT", bia, { id: chosen }, { visibility: "people", emails: [bia.email, caio.email, rui.email, dani.email] })).status).toBe(200);
    await call("sealed", "PUT", bia, { id: chosen }, { wraps: [wrap(dani.email, "summary"), wrap(dani.email, "transcript")] });
    const dropsOwners = await call("share", "PUT", caio, { id: chosen }, { visibility: "people", emails: [bia.email, caio.email, dani.email] });
    expect(dropsOwners.status).toBe(400);
    expect(((await dropsOwners.json()) as { message: string }).message).toBe(PARTICIPANT_REMOVES_OWN_ONLY);
    const dropsBias = await call("share", "PUT", caio, { id: chosen }, { visibility: "people", emails: [bia.email, caio.email, rui.email] });
    expect(dropsBias.status).toBe(400);
    for (const visibility of ["private", "link", "folder"]) {
      const changes = await call("share", "PUT", bia, { id: chosen }, { visibility, emails: [] });
      expect(changes.status).toBe(403);
      expect(((await changes.json()) as { message: string }).message).toBe(PARTICIPANT_ADDS_PEOPLE_ONLY);
    }
    expect((await call("meeting", "DELETE", bia, { id: chosen })).status).toBe(403);
    expect((await call("meeting", "DELETE", caio, { id: chosen })).status).toBe(403);
    expect(await shares(chosen)).toEqual(["bia<lia", "caio<lia", "dani<bia", "rui<lia"]);
    expect((await call("share", "PUT", bia, { id: chosen }, { visibility: "people", emails: [bia.email, caio.email, rui.email] })).status).toBe(200);
    expect(await shares(chosen)).toEqual(["bia<lia", "caio<lia", "rui<lia"]);
    expect(await wrapsOf(chosen)).not.toContain("dani/summary");
    const row = await database.pool.query<{ visibility: string; owner_id: string; deleted: boolean }>("SELECT visibility, owner_id, deleted_at IS NOT NULL AS deleted FROM meetings WHERE id = $1", [chosen]);
    expect(row.rows[0]).toEqual({ visibility: "people", owner_id: lia.id, deleted: false });
  });

  it("lets participants rename a meeting without encryption, and keeps the recording settings with the owner", async () => {
    const chosen = await oneMeeting({ sealed: false });
    expect((await call("meeting", "PATCH", caio, { id: chosen }, { title: "Planejamento do ciclo" })).status).toBe(200);
    expect((await call("meeting", "PATCH", rui, { id: chosen }, { title: "Outro" })).status).toBe(403);
    expect((await call("meeting", "PATCH", bia, { id: chosen }, { onEndFolderId: null })).status).toBe(403);
    expect((await call("regenerate", "POST", rui, { id: chosen }, {})).status).toBe(403);
    const row = await database.pool.query<{ title: string }>("SELECT title FROM meetings WHERE id = $1", [chosen]);
    expect(row.rows[0]!.title).toBe("Planejamento do ciclo");
    const answer = await call("share", "PUT", bia, { id: chosen }, { visibility: "people", emails: [bia.email, caio.email, rui.email, dani.email] });
    expect(answer.status).toBe(200);
    expect(await shares(chosen)).toEqual(["bia<lia", "caio<lia", "dani<bia", "rui<lia"]);
  });

  it("stops when the owner takes the meeting out of the people the call reached", async () => {
    const chosen = await oneMeeting();
    await database.pool.query("UPDATE meetings SET visibility = 'link' WHERE id = $1", [chosen]);
    expect((await readMeetingAs(database.pool, chosen, caio, DOMAINS))?.access).toMatchObject({ role: "link", canShare: false, canEdit: false });
    expect((await call("share", "PUT", caio, { id: chosen }, { visibility: "people", emails: [caio.email, dani.email] })).status).toBe(403);
    expect((await (await call("pending", "GET", caio)).json()) as { items: Pending[] }).toEqual({ items: [] });
  });

  it("tells the app who may share and edit, and which people stay", async () => {
    const chosen = await oneMeeting();
    await call("share", "PUT", caio, { id: chosen }, { visibility: "people", emails: [bia.email, caio.email, rui.email, dani.email] });
    type NoteBody = { access: { canShare: boolean; canEdit: boolean }; canShareWithPeople: boolean; canEditParticipants: boolean; sharePeople: { email: string; canRemove: boolean }[] };
    const note = (await (await call("note", "GET", caio, { id: chosen })).json()) as NoteBody;
    expect(note.access).toMatchObject({ canShare: true, canEdit: true });
    expect(note.canShareWithPeople).toBe(true);
    expect(note.canEditParticipants).toBe(false);
    expect(note.sharePeople.map((one) => `${one.email.split(/[.@]/)[0]}:${one.canRemove}`)).toEqual(["bia:false", "caio:false", "rui:false", "dani:true"]);
    const byHand = (await (await call("note", "GET", rui, { id: chosen })).json()) as NoteBody;
    expect(byHand.access).toMatchObject({ canShare: false, canEdit: false });
    expect(byHand.sharePeople).toEqual([]);
    const owned = (await (await call("note", "GET", lia, { id: chosen })).json()) as NoteBody;
    expect(owned.sharePeople.every((one) => one.canRemove)).toBe(true);
    for (const [one, view, canShare, recorded] of [[bia, "mine", true, true], [caio, "shared", true, false], [rui, "shared", false, false]] as const) {
      const feed = (await (await call("feed", "GET", one, {}, undefined, `?view=${view}`)).json()) as { meetings: { id: string; mine: boolean; canShare: boolean; recorded: boolean }[] };
      expect(feed.meetings.find((item) => item.id === chosen)).toMatchObject({ mine: false, canShare, recorded });
    }
    const biaShared = (await (await call("feed", "GET", bia, {}, undefined, "?view=shared")).json()) as { meetings: { id: string }[] };
    expect(biaShared.meetings.map((item) => item.id)).not.toContain(chosen);
  });
});
