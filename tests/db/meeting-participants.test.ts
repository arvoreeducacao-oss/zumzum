import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { saveDirectoryPeople } from "@/lib/directory";
import { linkEventToMeeting, saveInvitees } from "@/lib/meeting-invitees";
import { addMeetingParticipant, noteParticipants, participantsOf, type ParticipantSource } from "@/lib/meeting-participants";
import { createMeeting, setMeetingSharing } from "@/lib/meetings";
import { queryUser, sealWrittenRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const BASE = "http://aveia.test";
const route = (): Promise<Record<string, unknown>> => import("@/app/api/meetings/[id]/participants/route");

async function send(method: "POST" | "DELETE", email: string, meetingId: string, body: unknown): Promise<Response> {
  const handler = (await route())[method] as Handler | undefined;
  if (!handler) throw new Error(`missing ${method}`);
  return handler(
    new Request(`${BASE}/api/meetings/${meetingId}/participants`, {
      method,
      headers: { "x-auth-request-email": email, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: meetingId }) },
  );
}

describe.skipIf(!hasTestDatabase)("people added to a meeting by hand", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  const previousEnv = { ...process.env };

  const sourceOf = (id: string, speakers: string[] = []): ParticipantSource => ({
    id,
    speakers,
    ownerId: lia.id,
    ownerName: lia.name,
    ownerEmail: lia.email,
    ownerAvatarUrl: null,
  });

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_TOKEN_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    await saveDirectoryPeople(database.pool, [{ email: "bruna.reis@exemplo.com", name: "Bruna Reis", photoUrl: null }], new Date());
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("lists the person after who spoke, with the name the ZumZum knows", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Retro", source: "captions" });
    const created = await send("POST", lia.email, meeting, { email: " Bruna.Reis@exemplo.com ", name: "Bru" });
    expect(created.status).toBe(201);
    expect(((await created.json()) as { participant: unknown }).participant).toMatchObject({ name: "Bruna Reis", email: "bruna.reis@exemplo.com", added: true, spoke: false });
    const listed = await noteParticipants(database.pool, sourceOf(meeting, ["Caio Tavares"]), { id: lia.id, email: lia.email }, true);
    expect(listed.map(({ name, added }) => ({ name, added }))).toEqual([
      { name: "Lia Moreira", added: false },
      { name: "Caio Tavares", added: false },
      { name: "Bruna Reis", added: true },
    ]);
    const faces = (await participantsOf(database.pool, [sourceOf(meeting, ["Caio Tavares"])], { id: caio.id, email: caio.email })).get(meeting);
    expect(faces?.map((person) => person.name)).toEqual(["Caio Tavares", "Bruna Reis"]);
  });

  it("names someone from outside by the e-mail and refuses who is already listed", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Cliente", source: "captions" });
    const outside = await send("POST", lia.email, meeting, { email: "diego.souza@cliente.com" });
    expect(((await outside.json()) as { participant: { name: string } }).participant.name).toBe("Diego Souza");
    expect((await send("POST", lia.email, meeting, { email: "diego.souza@cliente.com" })).status).toBe(409);
    expect((await send("POST", lia.email, meeting, { email: lia.email })).status).toBe(409);
    expect((await send("POST", lia.email, meeting, { email: "not-an-email" })).status).toBe(400);
  });

  it("does not list an added person twice when the same person spoke", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "1:1", source: "captions" });
    await send("POST", lia.email, meeting, { email: caio.email });
    const listed = await noteParticipants(database.pool, sourceOf(meeting, ["Caio Tavares"]), { id: lia.id, email: lia.email }, true);
    expect(listed.filter((person) => person.name === "Caio Tavares")).toHaveLength(1);
    expect((await send("POST", lia.email, meeting, { email: caio.email })).status).toBe(409);
  });

  it("keeps two people with the same name when their e-mails differ", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Parceria", source: "captions" });
    await database.pool.query("INSERT INTO meeting_speakers (meeting_id, speaker, email, origin) VALUES ($1, 'Ana Souza', 'ana.souza@exemplo.com', 'calendar')", [meeting]);
    await sealWrittenRows(database.pool, { meetingId: meeting });
    expect((await send("POST", lia.email, meeting, { email: "ana.souza@cliente.com", name: "Ana Souza" })).status).toBe(201);
    const listed = await noteParticipants(database.pool, sourceOf(meeting, ["Ana Souza"]), { id: lia.id, email: lia.email }, true);
    expect(listed.filter((person) => person.name === "Ana Souza").map((person) => person.email)).toEqual(["ana.souza@exemplo.com", "ana.souza@cliente.com"]);
  });

  it("does not pass the limit when people are added at the same time", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Assembleia", source: "captions" });
    await database.pool.query(
      "INSERT INTO meeting_participants (meeting_id, email, name, added_by) SELECT $1, 'pessoa' || n || '@cliente.com', 'Pessoa ' || n, $2 FROM generate_series(1, 49) AS n",
      [meeting, lia.id],
    );
    await Promise.all(Array.from({ length: 5 }, () => database.pool.query("SELECT pg_sleep(0.02)")));
    const outcomes = await Promise.all(["um", "dois", "tres", "quatro", "cinco"].map((who) => addMeetingParticipant(database.pool, meeting, { email: `${who}@cliente.com`, name: who }, lia.id)));
    expect(outcomes.filter((outcome) => outcome === "added")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === "full")).toHaveLength(4);
    const total = await database.pool.query<{ total: number }>("SELECT count(*)::int AS total FROM meeting_participants WHERE meeting_id = $1", [meeting]);
    expect(total.rows[0]?.total).toBe(50);
  });

  it("removes only who was added, and only for the owner", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Planejamento", source: "captions" });
    await setMeetingSharing(database.pool, meeting, { visibility: "link", folderId: null, shareTranscript: true });
    await send("POST", lia.email, meeting, { email: "bruna.reis@exemplo.com" });
    expect((await send("POST", caio.email, meeting, { email: "paula.nunes@exemplo.com" })).status).toBe(403);
    expect((await send("DELETE", caio.email, meeting, { email: "bruna.reis@exemplo.com" })).status).toBe(403);
    expect((await send("DELETE", lia.email, meeting, { email: "bruna.reis@exemplo.com" })).status).toBe(200);
    expect((await send("DELETE", lia.email, meeting, { email: "bruna.reis@exemplo.com" })).status).toBe(404);
    const rows = await database.pool.query("SELECT 1 FROM meeting_participants WHERE meeting_id = $1", [meeting]);
    expect(rows.rowCount).toBe(0);
  });

  it("lists who was invited while it records and keeps only who spoke after it ends", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Aurora", source: "app" });
    const invitees = [
      { email: "Caio.Tavares@exemplo.com", name: "Caio Tavares" },
      { email: "bruna.reis@exemplo.com", name: "Bruna Reis" },
      { email: lia.email, name: "Lia Moreira" },
    ];
    expect(await saveInvitees(database.pool, meeting, lia.email, invitees)).toBe(2);
    expect(await saveInvitees(database.pool, meeting, lia.email, invitees)).toBe(0);
    const live = await noteParticipants(database.pool, sourceOf(meeting), { id: lia.id, email: lia.email }, true);
    expect(live.map(({ name, added, invited }) => ({ name, added, invited }))).toEqual([
      { name: "Lia Moreira", added: false, invited: false },
      { name: "Bruna Reis", added: false, invited: true },
      { name: "Caio Tavares", added: false, invited: true },
    ]);
    const faces = (await participantsOf(database.pool, [sourceOf(meeting)], { id: lia.id, email: lia.email })).get(meeting);
    expect(faces?.map((person) => person.name)).toEqual(["Lia Moreira", "Bruna Reis", "Caio Tavares"]);

    await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = $1", [meeting]);
    await database.pool.query("INSERT INTO meeting_speakers (meeting_id, speaker, email, origin) VALUES ($1, 'Caio Tavares', 'caio.tavares@exemplo.com', 'calendar')", [meeting]);
    await sealWrittenRows(database.pool, { meetingId: meeting });
    const ended = await noteParticipants(database.pool, sourceOf(meeting, ["Lia Moreira", "Caio Tavares"]), { id: lia.id, email: lia.email }, true);
    expect(ended.map((person) => person.name)).toEqual(["Lia Moreira", "Caio Tavares"]);
    const withUnnamedVoice = await noteParticipants(database.pool, sourceOf(meeting, ["Lia Moreira", "Caio Tavares", "Pessoa 1"]), { id: lia.id, email: lia.email }, true);
    expect(withUnnamedVoice.map((person) => person.name)).toEqual(["Lia Moreira", "Caio Tavares", "Bruna Reis"]);
  });

  it("turns someone invited into someone added when the owner adds the person by hand", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Revisão", source: "app" });
    await saveInvitees(database.pool, meeting, lia.email, [{ email: "bruna.reis@exemplo.com", name: "Bruna Reis" }]);
    await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = $1", [meeting]);
    expect(await noteParticipants(database.pool, sourceOf(meeting), { id: lia.id, email: lia.email }, true)).toHaveLength(1);
    expect(await addMeetingParticipant(database.pool, meeting, { email: "bruna.reis@exemplo.com", name: "Bruna Reis" }, lia.id)).toBe("added");
    const listed = await noteParticipants(database.pool, sourceOf(meeting), { id: lia.id, email: lia.email }, true);
    expect(listed.map(({ name, added, invited }) => ({ name, added, invited }))).toEqual([
      { name: "Lia Moreira", added: false, invited: false },
      { name: "Bruna Reis", added: true, invited: false },
    ]);
  });

  it("lets the owner take someone invited off the list while it records", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Daily", source: "app" });
    await saveInvitees(database.pool, meeting, lia.email, [{ email: caio.email, name: caio.name }]);
    expect((await send("DELETE", lia.email, meeting, { email: caio.email })).status).toBe(200);
    expect(await noteParticipants(database.pool, sourceOf(meeting), { id: lia.id, email: lia.email }, true)).toHaveLength(1);
  });

  it("links the calendar event to the meeting only when no other meeting holds it", async () => {
    const first = await createMeeting(database.pool, { ownerId: lia.id, title: "Aurora", source: "app" });
    const second = await createMeeting(database.pool, { ownerId: lia.id, title: "Aurora de novo", source: "app" });
    await linkEventToMeeting(database.pool, lia.id, "evt_aurora123", first, { title: "Aurora", startsAt: "2026-12-02T19:00:00.000Z" });
    await linkEventToMeeting(database.pool, lia.id, "evt_aurora123", second, { title: "Aurora", startsAt: null });
    const linked = await queryUser<{ meeting_id: string; title: string }>(database.pool, "SELECT meeting_id, title FROM meeting_preparations WHERE user_id = $1 AND event_id = 'evt_aurora123'", [lia.id]);
    expect(linked.rows).toEqual([{ meeting_id: first, title: "Aurora" }]);
  });

  it("does not give the added person access to the note", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Só da Lia", source: "captions" });
    await send("POST", lia.email, meeting, { email: caio.email });
    const read = await import("@/lib/meetings").then(({ readMeetingAs }) => readMeetingAs(database.pool, meeting, { id: caio.id, email: caio.email }, ["exemplo.com"]));
    expect(read?.access.canRead ?? false).toBe(false);
  });
});
