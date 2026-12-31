import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addFolderMemberByEmail, createFolder } from "@/lib/folders";
import { rememberGranolaTemplates } from "@/lib/preferences";
import { createTemplate } from "@/lib/templates";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type ListedTemplate = {
  id: string;
  name: string;
  folderId: string | null;
  builtin: boolean;
  editable: boolean;
  fromGranola: boolean;
  context: string;
  titleKeywords: string[];
  meetingCount: number;
  thermometer: boolean;
  sections: { title: string; instruction: string }[];
};

const BASE = "http://aveia.test";

const collectionRoute = (): Promise<Record<string, unknown>> => import("@/app/api/app/templates/route");
const itemRoute = (): Promise<Record<string, unknown>> => import("@/app/api/app/templates/[id]/route");

async function send(module: Promise<Record<string, unknown>>, method: string, token: string, params: Record<string, string> = {}, body?: unknown) {
  const handler = (await module)[method] as Handler | undefined;
  if (!handler) throw new Error(`missing ${method}`);
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  return handler(new Request(`${BASE}/api/app/templates`, init), { params: Promise.resolve(params) });
}

const draft = (overrides: Record<string, unknown> = {}) => ({
  name: "Checkpoint",
  context: "Conversa quinzenal com o time.",
  sections: [{ title: "Combinados", instruction: "O que ficou combinado." }],
  titleKeywords: ["checkpoint"],
  folderId: null,
  thermometer: false,
  ...overrides,
});

describe.skipIf(!hasTestDatabase)("app template routes", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let liaToken: string;
  let caioToken: string;
  let teamId: string;
  let foreignTeamId: string;
  let caioTemplateId: string;
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "lia.moreira@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_TOKEN_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    liaToken = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    caioToken = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    teamId = await createFolder(database.pool, lia.id, "Produto");
    await addFolderMemberByEmail(database.pool, teamId, lia, caio.email);
    foreignTeamId = await createFolder(database.pool, caio.id, "Só do Caio");
    caioTemplateId = await createTemplate(database.pool, caio.id, draft({ name: "Do Caio", folderId: teamId }));
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("lists the editor fields and only the teams the person belongs to", async () => {
    const ownId = await createTemplate(database.pool, lia.id, draft({ name: "Vindo do Granola" }));
    await rememberGranolaTemplates(database.pool, lia.id, [ownId]);
    const body = (await (await send(collectionRoute(), "GET", liaToken)).json()) as { templates: ListedTemplate[]; folders: { id: string; name: string }[] };
    const own = body.templates.find((template) => template.id === ownId);
    expect(own).toMatchObject({ editable: true, fromGranola: true, context: "Conversa quinzenal com o time.", titleKeywords: ["checkpoint"], meetingCount: 0, folderId: null });
    expect(body.templates.find((template) => template.id === caioTemplateId)).toMatchObject({ editable: false, folderId: teamId });
    expect(body.templates.filter((template) => template.builtin).every((template) => !template.editable)).toBe(true);
    expect(body.folders.map((folder) => folder.id)).toContain(teamId);
    expect(body.folders.map((folder) => folder.id)).not.toContain(foreignTeamId);
  });

  it("creates, updates and deletes the person's own template", async () => {
    const created = await send(collectionRoute(), "POST", liaToken, {}, draft({ name: "Retro" }));
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const updated = await send(itemRoute(), "PUT", liaToken, { id }, draft({ name: "Retro do time", folderId: teamId, thermometer: true }));
    expect(updated.status).toBe(200);
    const row = await database.pool.query<{ name: string; folder_id: string; thermometer: boolean }>("SELECT name, folder_id, thermometer FROM templates WHERE id = $1", [id]);
    expect(row.rows[0]).toEqual({ name: "Retro do time", folder_id: teamId, thermometer: true });
    expect((await send(itemRoute(), "DELETE", liaToken, { id })).status).toBe(200);
    const listed = (await (await send(collectionRoute(), "GET", liaToken)).json()) as { templates: ListedTemplate[] };
    expect(listed.templates.some((template) => template.id === id)).toBe(false);
  });

  it("refuses to change a built-in template or one someone else created", async () => {
    const listed = (await (await send(collectionRoute(), "GET", liaToken)).json()) as { templates: ListedTemplate[] };
    const builtin = listed.templates.find((template) => template.builtin);
    expect(builtin).toBeDefined();
    expect((await send(itemRoute(), "PUT", liaToken, { id: builtin?.id ?? "" }, draft())).status).toBe(403);
    expect((await send(itemRoute(), "PUT", liaToken, { id: caioTemplateId }, draft())).status).toBe(403);
    expect((await send(itemRoute(), "DELETE", liaToken, { id: caioTemplateId })).status).toBe(403);
    const row = await database.pool.query<{ name: string; deleted_at: Date | null }>("SELECT name, deleted_at FROM templates WHERE id = $1", [caioTemplateId]);
    expect(row.rows[0]).toEqual({ name: "Do Caio", deleted_at: null });
  });

  it("refuses a team the person does not belong to and an invalid id", async () => {
    expect((await send(collectionRoute(), "POST", liaToken, {}, draft({ folderId: foreignTeamId }))).status).toBe(403);
    expect((await send(itemRoute(), "PUT", liaToken, { id: "not-an-id" }, draft())).status).toBe(404);
    expect((await send(collectionRoute(), "POST", caioToken, {}, draft({ sections: [] }))).status).toBe(400);
  });
});
