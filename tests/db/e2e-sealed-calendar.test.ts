import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgendaEvent } from "@/lib/calendar/agenda";
import { createPersonalFolder } from "@/lib/personal-folders";
import { loadPreparation, savePreparation } from "@/lib/preparations";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };

const BASE = "http://aveia.test";
const INVITEES = [
  { email: "caio.tavares@exemplo.com", name: "Caio Tavares" },
  { email: "bruna.reis@exemplo.com", name: "Bruna Reis" },
  { email: "lia.moreira@exemplo.com", name: "Lia Moreira" },
];

vi.mock("@/lib/calendar/agenda", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/calendar/agenda")>();
  return {
    ...actual,
    loadAgendaEvent: async (_db: unknown, _userId: string, _settings: unknown, eventId: string): Promise<AgendaEvent> => ({
      state: "ready",
      googleEmail: "lia.moreira@exemplo.com",
      item: {
        id: eventId,
        title: "Daily do time",
        startsAt: "2026-12-21T13:00:00.000Z",
        endsAt: "2026-12-21T13:30:00.000Z",
        joinUrl: "https://meet.google.com/abc-defg-hij",
        joinKind: "meet",
        others: INVITEES.length - 1,
        attendees: INVITEES,
        moment: "now",
      },
    }),
  };
});

describe.skipIf(!hasTestDatabase)("a sealed meeting keeps its calendar event and invitees", () => {
  let database: TestDatabase;
  let lia: Person;
  let token = "";
  const previousEnv = { ...process.env };

  const wraps = () => ["owner", "summary", "transcript"].map((kind) => ({ email: lia.email, kind, keyVersion: 1, wrap: randomBytes(80).toString("base64url") }));

  const appStart = async (session: string, calendarEventId: unknown): Promise<string> => {
    const { POST } = await import("@/app/api/app/captions/route");
    const response = await POST(
      new Request(`${BASE}/api/app/captions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "user-agent": "aveia-desktop/0.9.0" },
        body: JSON.stringify({ session, captions: true, inCall: true, lines: [], sentAt: Date.now(), command: "start", title: "", tab: 0, id: 1, calendarEventId, e2e: { fields: {}, wraps: wraps() } }),
      }),
    );
    expect(response.status).toBe(200);
    const answer = (await response.json()) as { meetingId: string; sealed: boolean };
    expect(answer.sealed).toBe(true);
    return answer.meetingId;
  };

  const browserStart = async (calendarEventId: unknown): Promise<string> => {
    const { POST } = await import("@/app/api/meetings/route");
    const response = await POST(
      new Request(`${BASE}/api/meetings`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-auth-request-email": lia.email },
        body: JSON.stringify({ sources: ["mic"], onEndFolderId: null, calendarEventId, e2e: { fields: {}, wraps: wraps() } }),
      }),
      { params: Promise.resolve({}) },
    );
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };

  const invitees = async (meetingId: string) =>
    (await database.pool.query<{ email: string }>("SELECT email FROM meeting_participants WHERE meeting_id = $1 ORDER BY email", [meetingId])).rows.map((row) => row.email);

  const linkedEvent = async (meetingId: string) =>
    (await database.pool.query<{ event_id: string }>("SELECT event_id FROM meeting_preparations WHERE meeting_id = $1 AND user_id = $2", [meetingId, lia.id])).rows.map((row) => row.event_id);

  const serverNotes = async (meetingId: string) => (await database.pool.query<{ my_notes: string }>("SELECT my_notes FROM notes WHERE meeting_id = $1", [meetingId])).rows[0]?.my_notes;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_TOKEN_KEY;
    delete process.env.AVEIA_MIN_RECORDING_VERSION;
    delete process.env.AVEIA_E2E_EMAILS;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    token = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [lia.id, randomBytes(64), randomBytes(64)]);
  });

  beforeEach(() => {
    process.env.AVEIA_E2E = "on";
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("links the app's sealed start to the event, saves the invitees and keeps the prepared notes off the server", async () => {
    const own = await createPersonalFolder(database.pool, lia.id, "Escolas");
    await savePreparation(database.pool, lia.id, "evt_sealed_app", { title: "Daily", startsAt: null, onEndChosen: false, onEndFolderId: null, personalFolderIds: [own.id], myNotes: "Levar os números" });
    const meetingId = await appStart("sessao-agenda", "evt_sealed_app");
    expect((await loadPreparation(database.pool, lia.id, "evt_sealed_app"))?.meetingId).toBe(meetingId);
    await vi.waitFor(async () => expect(await invitees(meetingId)).toEqual(["bruna.reis@exemplo.com", "caio.tavares@exemplo.com"]));
    const folders = await database.pool.query<{ folder_id: string }>("SELECT folder_id FROM personal_folder_meetings WHERE meeting_id = $1", [meetingId]);
    expect(folders.rows.map((row) => row.folder_id)).toEqual([own.id]);
    expect(await serverNotes(meetingId)).toBe("");
    expect((await database.pool.query<{ title: string }>("SELECT title FROM meetings WHERE id = $1", [meetingId])).rows[0]?.title).toBe("");
  });

  it("links the browser's sealed start to the event and saves the invitees", async () => {
    const meetingId = await browserStart("evt_sealed_web");
    await vi.waitFor(async () => expect(await invitees(meetingId)).toEqual(["bruna.reis@exemplo.com", "caio.tavares@exemplo.com"]));
    expect(await linkedEvent(meetingId)).toEqual(["evt_sealed_web"]);
    expect(await serverNotes(meetingId)).toBe("");
  });

  it("links nothing when the event id is not a calendar event id", async () => {
    const fromApp = await appStart("sessao-errada", "../evt");
    const fromBrowser = await browserStart("../evt");
    await new Promise((resolve) => setTimeout(resolve, 200));
    for (const meetingId of [fromApp, fromBrowser]) {
      expect(await linkedEvent(meetingId)).toEqual([]);
      expect(await invitees(meetingId)).toEqual([]);
    }
  });
});
