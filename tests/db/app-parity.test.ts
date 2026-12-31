import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addFolderMemberByEmail, createFolder, removeFolderMember } from "@/lib/folders";
import { createMeeting, endMeeting, moveMeetingToTrash, saveGeneratedNotes, saveMyNotes, setMeetingSharing, upsertCaptionLines } from "@/lib/meetings";
import { taskIdOf } from "@/lib/notes/schema";
import { createDeviceToken } from "@/lib/users";
import { queryMeeting } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Headers = Record<string, string>;
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type RouteModule = Record<string, unknown>;

const BASE = "http://aveia.test";
const HOUR = 60 * 60 * 1000;
const BASE_TIME = Math.floor(Date.now() / HOUR) * HOUR - 72 * HOUR;
const NO_ID = "zzzzzzzzzzzzzzzzzzzzzz";

const MODULES = {
  sidebar: () => import("@/app/api/app/sidebar/route"),
  feed: () => import("@/app/api/app/feed/route"),
  search: () => import("@/app/api/app/search/route"),
  tasks: () => import("@/app/api/app/tasks/route"),
  ask: () => import("@/app/api/app/ask/route"),
  templates: () => import("@/app/api/app/templates/route"),
  template: () => import("@/app/api/app/templates/[id]/route"),
  recipes: () => import("@/app/api/app/recipes/route"),
  recipe: () => import("@/app/api/app/recipes/[id]/route"),
  briefs: () => import("@/app/api/app/briefs/route"),
  meeting: () => import("@/app/api/app/meetings/[id]/route"),
  note: () => import("@/app/api/app/meetings/[id]/note/route"),
  live: () => import("@/app/api/app/meetings/[id]/live/route"),
  notes: () => import("@/app/api/app/meetings/[id]/notes/route"),
  meetingAsk: () => import("@/app/api/app/meetings/[id]/ask/route"),
  share: () => import("@/app/api/app/meetings/[id]/share/route"),
  regenerate: () => import("@/app/api/app/meetings/[id]/regenerate/route"),
  followUp: () => import("@/app/api/app/meetings/[id]/follow-up/route"),
  restore: () => import("@/app/api/app/meetings/[id]/restore/route"),
  task: () => import("@/app/api/app/meetings/[id]/tasks/[taskId]/route"),
  aiKey: () => import("@/app/api/app/ai-key/route"),
  usage: () => import("@/app/api/app/usage/route"),
} as const;

type ModuleName = keyof typeof MODULES;

async function call(
  name: ModuleName,
  method: string,
  headers: Headers,
  options: { path?: string; params?: Record<string, string>; body?: unknown } = {},
): Promise<Response> {
  const route = (await MODULES[name]()) as RouteModule;
  const handler = route[method] as Handler | undefined;
  if (!handler) throw new Error(`${name} não exporta ${method}`);
  const init: RequestInit = { method, headers: { ...headers, "content-type": "application/json" } };
  if (options.body !== undefined && method !== "GET") init.body = JSON.stringify(options.body);
  return handler(new Request(`${BASE}${options.path ?? "/api/app/x"}`, init), { params: Promise.resolve(options.params ?? {}) });
}

describe.skipIf(!hasTestDatabase)("rotas de paridade do app nativo", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let duda: Person;
  const tokens: Record<"lia" | "caio" | "duda" | "liaExtension" | "liaMcp", string> = { lia: "", caio: "", duda: "", liaExtension: "", liaMcp: "" };
  let produtoId: string;
  let antigoId: string;
  let privateId: string;
  let notesOnlyId: string;
  let fullId: string;
  let leftTeamId: string;
  let trashedId: string;
  let recordingId: string;
  const previousEnv = { ...process.env };
  const caioTaskId = taskIdOf("Caio manda a proposta");
  const liaTaskId = taskIdOf("revisar o contrato");

  const bearer = (token: string): Headers => ({ authorization: `Bearer ${token}` });

  const make = async (title: string, hoursAfter: number, speech: string) => {
    const startedAt = new Date(BASE_TIME + hoursAfter * HOUR);
    const id = await createMeeting(database.pool, { ownerId: lia.id, title, source: "captions", now: startedAt });
    await saveMyNotes(database.pool, id, `rascunho de ${title}`);
    await upsertCaptionLines(database.pool, id, [{ key: `fala-${title}`, speaker: "Lia", text: speech, seenAt: startedAt.getTime() + 1000 }]);
    await endMeeting(database.pool, id, "stopped", new Date(startedAt.getTime() + 30 * 60 * 1000));
    await saveGeneratedNotes(
      database.pool,
      id,
      {
        summary: `resumo de ${title}`,
        sections: [{ title: "Decisões", items: [{ text: "seguir com o piloto", mine: true }] }],
        templateName: "Reunião de time",
        model: "fake",
        tasks: [
          { id: caioTaskId, text: "Caio manda a proposta", owner: "Caio", kind: "explicit", mine: false },
          { id: liaTaskId, text: "revisar o contrato", owner: "Lia", kind: "explicit", mine: true },
        ],
      },
      null,
    );
    await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = $1", [id]);
    return id;
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "admin.aveia@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_USAGE_EMAILS;
    delete process.env.AVEIA_PUBLIC_URL;
    delete process.env.AI_GATEWAY_API_KEY;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.AVEIA_TOKEN_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    duda = await insertUser(database.pool, "duda.rocha@exemplo.com", "Duda Rocha");
    const admin = await insertUser(database.pool, "admin.aveia@exemplo.com", "Admin");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.caio = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    tokens.duda = (await createDeviceToken(database.pool, duda.id, "Mac da Duda", "app")).token;
    tokens.liaExtension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
    tokens.liaMcp = (await createDeviceToken(database.pool, lia.id, "Claude da Lia", "mcp")).token;
    produtoId = await createFolder(database.pool, lia.id, "Produto");
    await addFolderMemberByEmail(database.pool, produtoId, admin, caio.email);
    antigoId = await createFolder(database.pool, lia.id, "Antigo");
    await addFolderMemberByEmail(database.pool, antigoId, admin, duda.email);
    privateId = await make("Privada", 0, "fala privada");
    notesOnlyId = await make("Só notas", 1, "fala secreta");
    fullId = await make("Completa", 2, "fala aberta");
    leftTeamId = await make("Do time antigo", 3, "fala do antigo");
    trashedId = await make("Na lixeira", 4, "fala da lixeira");
    await setMeetingSharing(database.pool, notesOnlyId, { visibility: "folder", folderId: produtoId, shareTranscript: false });
    await setMeetingSharing(database.pool, fullId, { visibility: "folder", folderId: produtoId, shareTranscript: true });
    await setMeetingSharing(database.pool, leftTeamId, { visibility: "folder", folderId: antigoId, shareTranscript: true });
    await setMeetingSharing(database.pool, trashedId, { visibility: "folder", folderId: produtoId, shareTranscript: true });
    await moveMeetingToTrash(database.pool, trashedId);
    await removeFolderMember(database.pool, antigoId, duda, duda.id);
    recordingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Gravando agora", source: "app", now: new Date() });
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("toda rota nova só aceita o token do app: header do proxy forjado, token da extensão, do MCP e nada dão 401", async () => {
    const id = { id: privateId };
    const calls: [ModuleName, string, Record<string, string>?][] = [
      ["sidebar", "GET"],
      ["feed", "GET"],
      ["search", "GET"],
      ["tasks", "GET"],
      ["ask", "POST"],
      ["templates", "GET"],
      ["templates", "POST"],
      ["template", "PUT", { id: "11111111-1111-4111-8111-111111111111" }],
      ["template", "DELETE", { id: "11111111-1111-4111-8111-111111111111" }],
      ["recipes", "GET"],
      ["recipes", "POST"],
      ["recipe", "DELETE", { id: "abcdefabcdef" }],
      ["briefs", "GET"],
      ["meeting", "PATCH", id],
      ["meeting", "DELETE", id],
      ["note", "GET", id],
      ["live", "GET", id],
      ["notes", "PUT", id],
      ["meetingAsk", "POST", id],
      ["share", "PUT", id],
      ["regenerate", "POST", id],
      ["followUp", "POST", id],
      ["restore", "POST", id],
      ["task", "PUT", { id: privateId, taskId: liaTaskId }],
      ["aiKey", "GET"],
      ["usage", "GET"],
    ];
    const forged = { "x-auth-request-email": lia.email, "x-auth-request-user": lia.email };
    for (const headers of [forged, bearer(tokens.liaExtension), bearer(tokens.liaMcp), {}]) {
      for (const [name, method, params] of calls) {
        const response = await call(name, method, headers, { params, body: { question: "oi", myNotes: "x", done: true, visibility: "private" } });
        expect(response.status, `${method} ${name}`).toBe(401);
        expect(await response.json()).toMatchObject({ error: "unauthenticated" });
      }
    }
    const untouched = await queryMeeting<{ my_notes: string; deleted_at: Date | null; visibility: string }>(
      database.pool,
      "SELECT n.my_notes, m.deleted_at, m.visibility FROM meetings m JOIN notes n ON n.meeting_id = m.id WHERE m.id = $1",
      [privateId],
    );
    expect(untouched.rows[0]).toEqual({ my_notes: "rascunho de Privada", deleted_at: null, visibility: "private" });
  });

  it("reunião de outra pessoa, de time de que saiu, na lixeira de outra pessoa e id inválido dão 404 em toda rota de reunião", async () => {
    const cases: [string, string][] = [
      [tokens.caio, privateId],
      [tokens.duda, leftTeamId],
      [tokens.caio, trashedId],
      [tokens.lia, NO_ID],
      [tokens.lia, "nao-e-id"],
    ];
    const reads: [ModuleName, string][] = [
      ["note", "GET"],
      ["live", "GET"],
      ["meetingAsk", "POST"],
      ["followUp", "POST"],
      ["notes", "PUT"],
      ["share", "PUT"],
      ["regenerate", "POST"],
      ["restore", "POST"],
      ["meeting", "PATCH"],
      ["meeting", "DELETE"],
    ];
    for (const [token, id] of cases) {
      for (const [name, method] of reads) {
        const response = await call(name, method, bearer(token), { params: { id }, body: { question: "o que decidimos?", myNotes: "invasão", visibility: "link" } });
        expect(response.status, `${method} ${name} ${id}`).toBe(404);
        expect(await response.json()).toMatchObject({ error: "not-found" });
      }
      const task = await call("task", "PUT", bearer(token), { params: { id, taskId: caioTaskId }, body: { done: true } });
      expect(task.status).toBe(404);
    }
    const marks = await database.pool.query("SELECT 1 FROM task_marks");
    expect(marks.rows).toHaveLength(0);
  });

  it("quem saiu do time não vê mais a lista do time nem as reuniões dele", async () => {
    const team = await call("feed", "GET", bearer(tokens.duda), { path: `/api/app/feed?folderId=${antigoId}` });
    expect(team.status).toBe(404);
    const all = await (await call("feed", "GET", bearer(tokens.duda), { path: "/api/app/feed" })).json();
    expect(all.meetings).toEqual([]);
    const sidebar = await (await call("sidebar", "GET", bearer(tokens.duda))).json();
    expect(sidebar).toMatchObject({ mineCount: 0, sharedCount: 0, folders: [] });
    const search = await (await call("search", "GET", bearer(tokens.duda), { path: "/api/app/search?q=fala" })).json();
    expect(search).toEqual({ query: "fala", total: 0, limited: false, groups: [] });
  });

  it("compartilhar só as notas nunca devolve a transcrição para quem não é dona", async () => {
    const note = await call("note", "GET", bearer(tokens.caio), { params: { id: notesOnlyId } });
    expect(note.status).toBe(200);
    const noteBody = await note.json();
    expect(noteBody.access).toEqual({ role: "folder", canEdit: false, canShare: false, canReadTranscript: false, inTrash: false });
    expect(noteBody.myNotes).toBe("");
    expect(noteBody.meeting.peopleLabel).toBe("");
    expect(noteBody.templates).toEqual([]);
    expect(noteBody.folders).toEqual([]);
    expect(noteBody.outsideSpeakers).toBe(0);
    expect(noteBody.participants).toEqual([{ name: "Lia Moreira", initials: "LM", photoUrl: null, tone: expect.any(String), email: null, recorded: true, spoke: false, added: false, invited: false }]);
    expect(noteBody.inactivityMinutes).toBeNull();
    expect(noteBody.meeting.endedReason).toBe("stopped");
    const live = await (await call("live", "GET", bearer(tokens.caio), { params: { id: notesOnlyId }, path: "/api/app/x" })).json();
    expect(live).toMatchObject({ transcriptAvailable: false, lines: [], pendingChunks: 0 });
    const search = await (await call("search", "GET", bearer(tokens.caio), { path: "/api/app/search?q=secreta" })).json();
    const feed = await (await call("feed", "GET", bearer(tokens.caio), { path: "/api/app/feed?q=secreta" })).json();
    for (const body of [noteBody, live, search, feed]) expect(JSON.stringify(body)).not.toContain("fala secreta");
    expect(search.groups).toEqual([]);
    expect(feed.meetings).toEqual([]);
    expect(JSON.stringify(noteBody)).not.toContain("rascunho");
  });

  it("colega do time lê a transcrição quando ela foi compartilhada e acha pela busca", async () => {
    const live = await (await call("live", "GET", bearer(tokens.caio), { params: { id: fullId } })).json();
    expect(live.transcriptAvailable).toBe(true);
    expect(live.lines.map((line: { text: string }) => line.text)).toEqual(["fala aberta"]);
    const search = await (await call("search", "GET", bearer(tokens.caio), { path: "/api/app/search?q=aberta" })).json();
    expect(search.total).toBe(1);
    expect(search.groups).toEqual([
      {
        match: "transcript",
        label: "Nas transcrições",
        results: [{ meeting: expect.objectContaining({ id: fullId }), snippet: "fala aberta", speaker: "Lia" }],
      },
    ]);
  });

  it("a nota da dona traz minhas notas, notas geradas, tarefas, modelos e times", async () => {
    const body = await (await call("note", "GET", bearer(tokens.lia), { params: { id: fullId } })).json();
    expect(body.meeting).toMatchObject({ id: fullId, title: "Completa", state: "ready", mine: true, visibility: "folder", folderId: produtoId, folderName: "Produto", url: `${BASE}/n/${fullId}` });
    expect(body.access).toEqual({ role: "owner", canEdit: true, canShare: true, canReadTranscript: true, inTrash: false });
    expect(body.myNotes).toBe("rascunho de Completa");
    expect(body.generated).toEqual({ summary: "resumo de Completa", sections: [{ title: "Decisões", items: [{ text: "seguir com o piloto", mine: true }] }], templateName: "Reunião de time" });
    expect(body.tasks).toEqual([
      { id: caioTaskId, text: "Caio manda a proposta", owner: "Caio", kind: "explicit", mine: false, done: false },
      { id: liaTaskId, text: "revisar o contrato", owner: "Lia", kind: "explicit", mine: true, done: false },
    ]);
    expect(body.folders.map((folder: { name: string }) => folder.name)).toEqual(["Produto", "Antigo"]);
    expect(body.templates.length).toBeGreaterThan(0);
    expect(body.meeting.endedReason).toBe("stopped");
    expect(body.outsideSpeakers).toBe(1);
    expect(body.audience.map((person: { name: string }) => person.name)).toEqual(["Lia Moreira", "Caio Tavares"]);
    expect(body.participants).toEqual([
      { name: "Lia Moreira", initials: "LM", photoUrl: null, tone: "me", email: lia.email, recorded: true, spoke: true, added: false, invited: false },
    ]);
    expect(body.meeting.startedLabel).not.toContain("min");
    expect(body.meeting.whenLabel.startsWith(body.meeting.startedLabel)).toBe(true);
    expect(body.inactivityMinutes).toBeNull();
  });

  it("feed agrupa como o site, separa minhas e compartilhadas, e mostra o time e a lixeira", async () => {
    const all = await (await call("feed", "GET", bearer(tokens.lia), { path: "/api/app/feed?limit=2" })).json();
    expect(all.heading).toMatch(/, Lia$/);
    expect(all.weekSummary).toEqual(expect.any(String));
    expect(all.meetings.map((item: { title: string }) => item.title)).toEqual(["Gravando agora", "Do time antigo"]);
    expect(all.meetings[1]).toMatchObject({ chip: { label: "Time Antigo", tone: "green" }, durationLabel: "30 min", mine: true });
    expect(all.meetings[1].dayKey).toEqual(expect.any(String));
    expect(all.meetings[1].dayLabel).not.toMatch(/^Hoje/);
    expect(all.meetings[0].chip).toEqual({ label: "Gravando", tone: "red" });
    expect(all.meetings[0].face).toEqual({ people: [{ initials: "LM", photoUrl: null, tone: "me" }], rest: 0 });
    expect(all.meetings[1].face.people).toHaveLength(1);
    const next = await (await call("feed", "GET", bearer(tokens.lia), { path: `/api/app/feed?limit=10&cursor=${all.nextCursor}` })).json();
    expect(next.meetings.map((item: { title: string }) => item.title)).toEqual(["Completa", "Só notas", "Privada"]);
    expect(next.meetings[2].chip).toEqual({ label: "Só você", tone: "plain" });
    const shared = await (await call("feed", "GET", bearer(tokens.caio), { path: "/api/app/feed?view=shared" })).json();
    for (const item of shared.meetings) expect(item.face.people.every((person: { tone: string }) => person.tone !== "me")).toBe(true);
    expect(shared.heading).toBe("Compartilhadas comigo");
    expect(shared.weekSummary).toBe("Nenhuma reunião gravada esta semana.");
    expect(shared.meetings.map((item: { title: string; subtitle: string }) => [item.title, item.subtitle.split(" · ")[0]])).toEqual([
      ["Completa", "Compartilhada por Lia Moreira"],
      ["Só notas", "Compartilhada por Lia Moreira"],
    ]);
    const mine = await (await call("feed", "GET", bearer(tokens.caio), { path: "/api/app/feed?view=mine" })).json();
    expect(mine.meetings).toEqual([]);
    expect(mine.weekSummary).toBe("Nenhuma reunião gravada esta semana.");
    const liaMine = await (await call("feed", "GET", bearer(tokens.lia), { path: "/api/app/feed?view=mine" })).json();
    expect(liaMine.weekSummary).toBe(all.weekSummary);
    const searched = await (await call("feed", "GET", bearer(tokens.lia), { path: "/api/app/feed?view=mine&q=piloto" })).json();
    expect(searched.weekSummary).toBeNull();
    const team = await (await call("feed", "GET", bearer(tokens.caio), { path: `/api/app/feed?folderId=${produtoId}` })).json();
    expect(team.heading).toBe("Produto");
    expect(team.weekSummary).toBeNull();
    expect(team.meetings.map((item: { id: string }) => item.id)).toEqual([fullId, notesOnlyId]);
    const trash = await (await call("feed", "GET", bearer(tokens.lia), { path: "/api/app/feed?view=trash" })).json();
    expect(trash.meetings.map((item: { id: string }) => item.id)).toEqual([trashedId]);
    const caioTrash = await (await call("feed", "GET", bearer(tokens.caio), { path: "/api/app/feed?view=trash" })).json();
    expect(caioTrash.meetings).toEqual([]);
    const bad = await call("feed", "GET", bearer(tokens.lia), { path: "/api/app/feed?view=todas" });
    expect(bad.status).toBe(400);
  });

  it("uso e custo fica fechado para quem não está na lista", async () => {
    const response = await call("usage", "GET", bearer(tokens.caio));
    expect(response.status).toBe(403);
  });

  it("barra lateral conta as reuniões, os times e as tarefas abertas", async () => {
    const body = await (await call("sidebar", "GET", bearer(tokens.caio))).json();
    expect(body.me).toEqual({ name: "Caio Tavares", email: caio.email, initials: "CT", avatarUrl: null, isAdmin: false, canSeeUsage: false });
    expect(body.mineCount).toBe(0);
    expect(body.sharedCount).toBe(2);
    expect(body.openTasks).toBe(2);
    expect(body.folders).toEqual([expect.objectContaining({ id: produtoId, name: "Produto", meetingCount: 2, memberCount: 2, isMember: true })]);
  });

  it("minhas tarefas lista o que ficou com a pessoa e marca como feita", async () => {
    const before = await (await call("tasks", "GET", bearer(tokens.caio))).json();
    expect(before.groups.map((group: { meetingId: string }) => group.meetingId)).toEqual([fullId, notesOnlyId]);
    expect(before.groups[0].tasks).toEqual([{ id: caioTaskId, text: "Caio manda a proposta", owner: "Caio", kind: "explicit", done: false }]);
    const marked = await call("task", "PUT", bearer(tokens.caio), { params: { id: fullId, taskId: caioTaskId }, body: { done: true } });
    expect(marked.status).toBe(200);
    expect(await marked.json()).toEqual({ ok: true, done: true });
    const after = await (await call("tasks", "GET", bearer(tokens.caio))).json();
    expect(after.groups[0].tasks[0].done).toBe(true);
    const unknown = await call("task", "PUT", bearer(tokens.caio), { params: { id: fullId, taskId: "0123456789abcdef" }, body: { done: true } });
    expect(unknown.status).toBe(404);
  });

  it("só a dona escreve: colega do time recebe 403 em notas, título, compartilhar, regenerar, lixeira e restaurar", async () => {
    const writes: [ModuleName, string, unknown][] = [
      ["notes", "PUT", { myNotes: "do colega" }],
      ["meeting", "PATCH", { title: "Renomeada" }],
      ["meeting", "DELETE", {}],
      ["share", "PUT", { visibility: "link" }],
      ["regenerate", "POST", {}],
      ["restore", "POST", {}],
    ];
    for (const [name, method, body] of writes) {
      const response = await call(name, method, bearer(tokens.caio), { params: { id: fullId }, body });
      expect(response.status, `${method} ${name}`).toBe(403);
    }
    const row = await queryMeeting<{ title: string; visibility: string; my_notes: string }>(
      database.pool,
      "SELECT m.title, m.visibility, n.my_notes FROM meetings m JOIN notes n ON n.meeting_id = m.id WHERE m.id = $1",
      [fullId],
    );
    expect(row.rows[0]).toEqual({ title: "Completa", visibility: "folder", my_notes: "rascunho de Completa" });
  });

  it("dona salva minhas notas durante a gravação e escolhe o modelo e o time", async () => {
    const saved = await call("notes", "PUT", bearer(tokens.lia), { params: { id: recordingId }, body: { myNotes: "anotação ao vivo" } });
    expect(saved.status).toBe(200);
    const template = (await (await call("templates", "GET", bearer(tokens.lia))).json()).templates[0];
    const patched = await call("meeting", "PATCH", bearer(tokens.lia), { params: { id: recordingId }, body: { templateId: template.id, onEndFolderId: produtoId } });
    expect(patched.status).toBe(200);
    const row = await queryMeeting<{ my_notes: string; template_id: string; on_end_folder_id: string }>(
      database.pool,
      "SELECT n.my_notes, m.template_id, m.on_end_folder_id FROM meetings m JOIN notes n ON n.meeting_id = m.id WHERE m.id = $1",
      [recordingId],
    );
    expect(row.rows[0]).toEqual({ my_notes: "anotação ao vivo", template_id: template.id, on_end_folder_id: produtoId });
    const trash = await call("meeting", "DELETE", bearer(tokens.lia), { params: { id: recordingId } });
    expect(trash.status).toBe(400);
    const regenerate = await call("regenerate", "POST", bearer(tokens.lia), { params: { id: recordingId } });
    expect(regenerate.status).toBe(400);
  });

  it("compartilhar com time de que não faz parte dá 403 e só as notas corta a transcrição do colega na hora", async () => {
    const foreign = await createFolder(database.pool, caio.id, "Do Caio");
    const refused = await call("share", "PUT", bearer(tokens.lia), { params: { id: privateId }, body: { visibility: "folder", folderId: foreign } });
    expect(refused.status).toBe(403);
    const ok = await call("share", "PUT", bearer(tokens.lia), { params: { id: privateId }, body: { visibility: "folder", folderId: produtoId, shareTranscript: false } });
    expect(ok.status).toBe(200);
    const live = await (await call("live", "GET", bearer(tokens.caio), { params: { id: privateId } })).json();
    expect(live).toMatchObject({ transcriptAvailable: false, lines: [] });
    await call("share", "PUT", bearer(tokens.lia), { params: { id: privateId }, body: { visibility: "private" } });
    const gone = await call("note", "GET", bearer(tokens.caio), { params: { id: privateId } });
    expect(gone.status).toBe(404);
  });

  it("lixeira: a dona abre, restaura e manda de volta; o colega deixa de ver", async () => {
    const own = await (await call("note", "GET", bearer(tokens.lia), { params: { id: trashedId } })).json();
    expect(own.access).toMatchObject({ inTrash: true, canEdit: false });
    const blocked = await call("notes", "PUT", bearer(tokens.lia), { params: { id: trashedId }, body: { myNotes: "x" } });
    expect(blocked.status).toBe(403);
    expect((await call("restore", "POST", bearer(tokens.lia), { params: { id: trashedId } })).status).toBe(200);
    expect((await call("note", "GET", bearer(tokens.caio), { params: { id: trashedId } })).status).toBe(200);
    expect((await call("meeting", "DELETE", bearer(tokens.lia), { params: { id: trashedId } })).status).toBe(200);
    expect((await call("note", "GET", bearer(tokens.caio), { params: { id: trashedId } })).status).toBe(404);
  });

  it("perguntas e rascunho sem chave de IA dão 503 e pergunta vazia dá 400", async () => {
    const empty = await call("ask", "POST", bearer(tokens.lia), { body: { question: " " } });
    expect(empty.status).toBe(400);
    const across = await call("ask", "POST", bearer(tokens.lia), { body: { question: "o que decidimos?" } });
    expect(across.status).toBe(503);
    expect(await across.json()).toMatchObject({ error: "no-key" });
    const one = await call("meetingAsk", "POST", bearer(tokens.caio), { params: { id: fullId }, body: { question: "o que decidimos?" } });
    expect(one.status).toBe(503);
    const followUp = await call("followUp", "POST", bearer(tokens.caio), { params: { id: fullId } });
    expect(followUp.status).toBe(503);
  });

  it("modelos, receitas e brief respondem para o token do app", async () => {
    const templates = await (await call("templates", "GET", bearer(tokens.lia))).json();
    expect(templates.templates[0]).toEqual(expect.objectContaining({ id: expect.any(String), name: expect.any(String), sections: expect.any(Array) }));
    const created = await call("recipes", "POST", bearer(tokens.lia), { body: { title: "Riscos", prompt: "Quais riscos ficaram?" } });
    expect(created.status).toBe(201);
    const { recipe } = await created.json();
    const listed = await (await call("recipes", "GET", bearer(tokens.lia))).json();
    expect(listed.recipes).toEqual([recipe]);
    expect(listed.builtin.length).toBeGreaterThan(0);
    const caioRecipes = await (await call("recipes", "GET", bearer(tokens.caio))).json();
    expect(caioRecipes.recipes).toEqual([]);
    expect((await call("recipe", "DELETE", bearer(tokens.lia), { params: { id: recipe.id } })).status).toBe(200);
    const briefs = await (await call("briefs", "GET", bearer(tokens.lia))).json();
    expect(briefs).toEqual({ state: "unavailable", briefs: {} });
  });
});
