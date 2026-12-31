import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addFolderMemberByEmail, createFolder } from "@/lib/folders";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type AppSettings = {
  capture: { consentMessage: string; recurringSameTeam: boolean; inactivityStopMinutes: number; agendaReminder: boolean };
  consentMessageChars: number;
  knownApps: { id: string; name: string }[];
  defaultTeamId: string | null;
  teams: { id: string; name: string }[];
  calendar: { available: boolean; googleEmail: string | null; hasPhoto: boolean };
  extensionConnected: boolean;
};

const BASE = "http://aveia.test";

const MODULES = {
  settings: () => import("@/app/api/app/settings/route"),
  defaultTeam: () => import("@/app/api/app/default-team/route"),
  calendar: () => import("@/app/api/app/calendar/route"),
  preferences: () => import("@/app/api/app/preferences/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, body?: unknown): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler | undefined;
  if (!handler) throw new Error(`${name} does not export ${method}`);
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  return handler(new Request(`${BASE}/api/app/x`, init), { params: Promise.resolve({}) });
}

async function settingsOf(token: string): Promise<AppSettings> {
  const response = await call("settings", "GET", token);
  expect(response.status).toBe(200);
  return (await response.json()) as AppSettings;
}

describe.skipIf(!hasTestDatabase)("the desktop app reads and changes the site settings in part 9c", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let admin: Person;
  const tokens = { lia: "", caio: "", liaExtension: "" };
  let productTeamId: string;
  let salesTeamId: string;
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "admin.aveia@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_PUBLIC_URL;
    delete process.env.AVEIA_TOKEN_KEY;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    admin = await insertUser(database.pool, "admin.aveia@exemplo.com", "Admin ZumZum");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.caio = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    productTeamId = await createFolder(database.pool, admin.id, "Produto", { joinCreator: false });
    await addFolderMemberByEmail(database.pool, productTeamId, admin, lia.email);
    salesTeamId = await createFolder(database.pool, admin.id, "Comercial", { joinCreator: false });
    await addFolderMemberByEmail(database.pool, salesTeamId, admin, caio.email);
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("answers the settings only to the app token", async () => {
    expect((await call("settings", "GET", "not-a-token")).status).toBe(401);
    tokens.liaExtension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
    expect((await call("settings", "GET", tokens.liaExtension)).status).toBe(401);
  });

  it("lists only the teams the person is in, the calendar state and the extension", async () => {
    const settings = await settingsOf(tokens.lia);
    expect(settings.teams).toEqual([{ id: productTeamId, name: "Produto" }]);
    expect(settings.defaultTeamId).toBeNull();
    expect(settings.calendar).toEqual({ available: false, googleEmail: null, hasPhoto: false });
    expect(settings.extensionConnected).toBe(true);
    expect(settings.consentMessageChars).toBe(500);
    expect(settings.knownApps).toContainEqual({ id: "helium", name: "Helium" });
    expect((await settingsOf(tokens.caio)).extensionConnected).toBe(false);
  });

  it("sets the default team only to a team the person is in, and clears it", async () => {
    expect((await call("defaultTeam", "PUT", tokens.liaExtension, { defaultFolderId: productTeamId })).status).toBe(401);
    expect((await call("defaultTeam", "PUT", tokens.lia, { defaultFolderId: salesTeamId })).status).toBe(403);
    expect((await call("defaultTeam", "PUT", tokens.lia, { defaultFolderId: productTeamId })).status).toBe(200);
    expect((await settingsOf(tokens.lia)).defaultTeamId).toBe(productTeamId);
    expect((await call("defaultTeam", "PUT", tokens.lia, { defaultFolderId: null })).status).toBe(200);
    expect((await settingsOf(tokens.lia)).defaultTeamId).toBeNull();
  });

  it("saves the notice, the repeat rule and the silence stop through the app preferences", async () => {
    const saved = await call("preferences", "POST", tokens.lia, { consentMessage: "Oi! Vou gravar esta reunião.", recurringSameTeam: false, inactivityStopMinutes: 30, agendaReminder: false });
    expect(saved.status).toBe(200);
    const { capture } = await settingsOf(tokens.lia);
    expect(capture).toMatchObject({ consentMessage: "Oi! Vou gravar esta reunião.", recurringSameTeam: false, inactivityStopMinutes: 30, agendaReminder: false });
  });

  it("disconnects the calendar of the person who asks and leaves the others", async () => {
    for (const person of [lia, caio]) {
      await database.pool.query("INSERT INTO calendar_connections (user_id, google_email, refresh_token_sealed) VALUES ($1, $2, 'sealed')", [person.id, person.email]);
    }
    await database.pool.query("UPDATE users SET avatar_url = 'https://exemplo.com/foto.png' WHERE id = $1", [lia.id]);
    expect((await call("calendar", "DELETE", tokens.liaExtension)).status).toBe(401);
    expect((await call("calendar", "DELETE", tokens.lia)).status).toBe(200);
    const left = await database.pool.query<{ user_id: string }>("SELECT user_id FROM calendar_connections ORDER BY user_id");
    expect(left.rows.map((row) => row.user_id)).toEqual([caio.id]);
    const avatar = await database.pool.query<{ avatar_url: string | null }>("SELECT avatar_url FROM users WHERE id = $1", [lia.id]);
    expect(avatar.rows[0]?.avatar_url).toBeNull();
  });
});
