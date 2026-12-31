import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildAppNoteView, toAppMeetingItem } from "@/lib/app-views";
import { createMeeting, endMeeting, listMeetingsForViewer, readMeetingAs, upsertCaptionLines } from "@/lib/meetings";
import { generateNotesForMeeting, type NotesModel } from "@/lib/notes/generate";
import { listTemplatesForUser } from "@/lib/templates";
import { queryMeeting } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

const PARTNER_TEMPLATE_ID = "00000000-0000-4000-8000-000000000003";
const SAME_ORIGIN = { origin: "http://aveia.test", host: "aveia.test", "sec-fetch-site": "same-origin" };

const modelAnswer = {
  summary: "O parceiro cobrou o repasse atrasado.",
  sections: [
    { title: "O que a outra parte trouxe", items: [{ text: "O repasse de outubro atrasou.", fromMyNotes: false }] },
    { title: "Combinados", items: [{ text: "**Lia** confere o repasse até sexta.", fromMyNotes: false }] },
  ],
  tasks: [],
  thermometer: {
    level: "risk",
    reason: "Pedro disse que pode sair se o repasse atrasar de novo.",
    signals: [
      { kind: "risk", text: "Pedro disse que pode sair se o repasse atrasar de novo." },
      { kind: "good", text: "Pedro elogiou o atendimento da Lia." },
    ],
  },
};

describe.skipIf(!hasTestDatabase)("termômetro da conversa no banco", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AI_GATEWAY_API_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  const call = (method: string, url: string, body?: unknown) =>
    new Request(`http://aveia.test${url}`, {
      method,
      headers: { "x-auth-request-email": lia.email, "content-type": "application/json", ...SAME_ORIGIN },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  it("o modelo de nota guarda, troca e duplica a escolha do termômetro", async () => {
    const collection = await import("@/app/api/templates/route");
    const single = await import("@/app/api/templates/[id]/route");
    const duplicate = await import("@/app/api/templates/[id]/duplicate/route");
    const noParams = { params: Promise.resolve({}) };
    const draft = { name: "Distribuidoras", context: "", sections: [{ title: "Pedidos", instruction: "" }], titleKeywords: [] };

    const created = await collection.POST(call("POST", "/api/templates", { ...draft, thermometer: true }), noParams);
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const plain = await collection.POST(call("POST", "/api/templates", { ...draft, name: "Sem termômetro" }), noParams);
    const { id: plainId } = (await plain.json()) as { id: string };

    const listed = async () => ((await (await collection.GET(call("GET", "/api/templates"), noParams)).json()) as { templates: { id: string; thermometer: boolean }[] }).templates;
    const flagOf = async (templateId: string) => (await listed()).find((template) => template.id === templateId)?.thermometer;
    expect(await flagOf(id)).toBe(true);
    expect(await flagOf(plainId)).toBe(false);
    expect(await flagOf(PARTNER_TEMPLATE_ID)).toBe(true);

    expect((await single.PUT(call("PUT", `/api/templates/${id}`, { ...draft, thermometer: false }), { params: Promise.resolve({ id }) })).status).toBe(200);
    expect(await flagOf(id)).toBe(false);

    const copied = await duplicate.POST(call("POST", `/api/templates/${PARTNER_TEMPLATE_ID}/duplicate`, {}), { params: Promise.resolve({ id: PARTNER_TEMPLATE_ID }) });
    expect(copied.status).toBe(201);
    const { id: copyId } = (await copied.json()) as { id: string };
    expect(await flagOf(copyId)).toBe(true);
  });

  it("a nota do modelo com termômetro guarda o termômetro e a lista mostra o nível", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Conversa com a distribuidora", source: "captions" });
    await upsertCaptionLines(database.pool, id, [{ key: "a", speaker: "Pedro Alves", text: "se atrasar de novo a gente sai", seenAt: Date.now() }]);
    await endMeeting(database.pool, id, "stopped");

    const calls: { prompt: string; thermometer?: boolean }[] = [];
    const fake: NotesModel = {
      id: "fake-model",
      async generate({ prompt, thermometer }) {
        calls.push({ prompt, thermometer });
        return modelAnswer;
      },
    };
    expect((await generateNotesForMeeting(database.pool, id, { model: fake, templateId: PARTNER_TEMPLATE_ID })).ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.thermometer).toBe(true);
    expect(calls[0]?.prompt).toContain("<termometro_da_conversa>");

    const saved = await queryMeeting(database.pool, "SELECT generated FROM notes WHERE meeting_id = $1", [id]);
    expect(saved.rows[0]!.generated.thermometer).toEqual(modelAnswer.thermometer);

    const items = await listMeetingsForViewer(database.pool, { id: lia.id, email: lia.email }, { kind: "mine" });
    const item = items.find((entry) => entry.id === id);
    expect(item?.thermometer).toBe("risk");
    expect(toAppMeetingItem(item!, lia.id, "http://aveia.test", new Date()).thermometer).toEqual({ level: "risk", label: "Termômetro: Risco" });

    const found = await readMeetingAs(database.pool, id, { id: lia.id, email: lia.email });
    const view = await buildAppNoteView(database.pool, { ...lia, defaultFolderId: null, avatarUrl: null }, found!, "http://aveia.test");
    expect(view.generated?.thermometer).toEqual(modelAnswer.thermometer);
  });

  it("a nota de modelo sem termômetro não pede nem guarda o termômetro", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Planejamento", source: "captions" });
    await upsertCaptionLines(database.pool, id, [{ key: "a", speaker: "Caio Tavares", text: "vamos de piloto", seenAt: Date.now() }]);
    await endMeeting(database.pool, id, "stopped");
    const defaultTemplate = (await listTemplatesForUser(database.pool, lia.id)).find((template) => template.isDefault);
    expect(defaultTemplate?.thermometer).toBe(false);

    const flags: (boolean | undefined)[] = [];
    const fake: NotesModel = {
      id: "fake-model",
      async generate({ thermometer }) {
        flags.push(thermometer);
        return { ...modelAnswer, sections: [{ title: "Decisões", items: [{ text: "Piloto.", fromMyNotes: false }] }] };
      },
    };
    expect((await generateNotesForMeeting(database.pool, id, { model: fake, templateId: defaultTemplate!.id })).ok).toBe(true);
    expect(flags).toEqual([undefined]);
    const saved = await queryMeeting(database.pool, "SELECT generated FROM notes WHERE meeting_id = $1", [id]);
    expect(saved.rows[0]!.generated.thermometer).toBeUndefined();
    const item = (await listMeetingsForViewer(database.pool, { id: lia.id, email: lia.email }, { kind: "mine" })).find((entry) => entry.id === id);
    expect(item?.thermometer).toBeNull();
  });
});
