import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCaptionBatch } from "@/lib/captions";
import { saveCapturePreferences } from "@/lib/capture-preferences";
import { handleCaptionBatch } from "@/lib/ext-captions";
import { addFolderMemberByEmail, createFolder } from "@/lib/folders";
import { createMeeting, endMeeting, loadMeetingWithoutAccessCheck, moveMeetingToTrash, saveGeneratedNotes, setMeetingSharing } from "@/lib/meetings";
import { taskIdOf } from "@/lib/notes/schema";
import { recurringTeamFor } from "@/lib/recurring";
import { listMyTasks, taskBelongsTo } from "@/lib/tasks";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

describe.skipIf(!hasTestDatabase)("tarefas, rascunho de e-mail e reunião recorrente", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let caio: { id: string; email: string; name: string };
  let dani: { id: string; email: string; name: string };
  let teamId: string;
  let sharedId: string;
  let privateId: string;
  const previousEnv = { ...process.env };
  const sendTask = { id: taskIdOf("Mandar a proposta"), text: "Mandar a proposta", owner: "Caio Tavares", kind: "explicit" as const, mine: false };
  const reviewTask = { id: taskIdOf("Revisar o contrato"), text: "Revisar o contrato", owner: "", kind: "inferred" as const, mine: true };

  const ready = async (ownerId: string, title: string) => {
    const id = await createMeeting(database.pool, { ownerId, title, source: "captions" });
    await endMeeting(database.pool, id, "stopped");
    await saveGeneratedNotes(database.pool, id, { summary: `resumo de ${title}`, sections: [], templateName: "Reunião de time", model: "fake", tasks: [sendTask, reviewTask] }, null);
    await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = $1", [id]);
    return id;
  };

  const put = async (meetingId: string, taskId: string, body: unknown, headers: Record<string, string>) => {
    const { PUT } = await import("@/app/api/meetings/[id]/tasks/[taskId]/route");
    return PUT(new Request(`http://aveia.test/api/meetings/${meetingId}/tasks/${taskId}`, { method: "PUT", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: meetingId, taskId }) });
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "lia.moreira@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AI_GATEWAY_API_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    dani = await insertUser(database.pool, "dani.prado@exemplo.com", "Dani Prado");
    teamId = await createFolder(database.pool, lia.id, "Produto");
    await addFolderMemberByEmail(database.pool, teamId, lia, caio.email);
    sharedId = await ready(lia.id, "Piloto");
    await setMeetingSharing(database.pool, sharedId, { visibility: "folder", folderId: teamId, shareTranscript: false });
    privateId = await ready(lia.id, "Privada");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("de quem é a tarefa: dono pelo mine, outros pelo nome", () => {
    expect(taskBelongsTo(reviewTask, "Lia Moreira", true)).toBe(true);
    expect(taskBelongsTo(reviewTask, "Caio Tavares", false)).toBe(false);
    expect(taskBelongsTo(sendTask, "Caio Tavares", false)).toBe(true);
    expect(taskBelongsTo({ owner: "Caio", mine: false }, "Caio Tavares", false)).toBe(true);
    expect(taskBelongsTo(sendTask, "Lia Moreira", true)).toBe(false);
  });

  it("marcar feita exige login, mesmo site e reunião legível; cada um marca a própria", async () => {
    expect((await put(sharedId, sendTask.id, { done: true }, {})).status).toBe(401);
    expect((await put(sharedId, sendTask.id, { done: true }, { "x-auth-request-email": caio.email, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await put(privateId, sendTask.id, { done: true }, { "x-auth-request-email": caio.email })).status).toBe(404);
    expect((await put(sharedId, sendTask.id, { done: true }, { "x-auth-request-email": dani.email })).status).toBe(404);
    expect((await put(sharedId, "ffffffffffffffff", { done: true }, { "x-auth-request-email": caio.email })).status).toBe(404);
    expect((await put(sharedId, "nao-e-id", { done: true }, { "x-auth-request-email": caio.email })).status).toBe(404);
    expect((await put(sharedId, sendTask.id, { done: "sim" }, { "x-auth-request-email": caio.email })).status).toBe(400);
    expect((await put(sharedId, sendTask.id, { done: true }, { "x-auth-request-email": caio.email })).status).toBe(200);
    const marks = await database.pool.query("SELECT user_id, done FROM task_marks WHERE meeting_id = $1", [sharedId]);
    expect(marks.rows).toEqual([{ user_id: caio.id, done: true }]);
    expect((await put(sharedId, sendTask.id, { done: false }, { "x-auth-request-email": caio.email })).status).toBe(200);
    const undone = await database.pool.query("SELECT done FROM task_marks WHERE meeting_id = $1 AND user_id = $2", [sharedId, caio.id]);
    expect(undone.rows[0].done).toBe(false);
  });

  it("Minhas tarefas só traz reunião legível e some com a lixeira", async () => {
    const caioTasks = await listMyTasks(database.pool, { id: caio.id, email: caio.email, name: caio.name });
    expect(caioTasks.map((group) => [group.meetingId, group.tasks.map((task) => task.text)])).toEqual([[sharedId, ["Mandar a proposta"]]]);
    const liaTasks = await listMyTasks(database.pool, { id: lia.id, email: lia.email, name: lia.name });
    expect(liaTasks.map((group) => group.meetingId).sort()).toEqual([privateId, sharedId].sort());
    expect(liaTasks[0]!.tasks.map((task) => task.text)).toEqual(["Revisar o contrato"]);
    const daniTasks = await listMyTasks(database.pool, { id: dani.id, email: dani.email, name: dani.name });
    expect(daniTasks).toEqual([]);
    await moveMeetingToTrash(database.pool, privateId);
    const afterTrash = await listMyTasks(database.pool, { id: lia.id, email: lia.email, name: lia.name });
    expect(afterTrash.map((group) => group.meetingId)).toEqual([sharedId]);
  });

  it("rascunho de e-mail: só quem lê a reunião, e sem chave de IA responde 503", async () => {
    const { POST } = await import("@/app/api/meetings/[id]/follow-up/route");
    const ask = (id: string, headers: Record<string, string>) => POST(new Request(`http://aveia.test/api/meetings/${id}/follow-up`, { method: "POST", headers }), { params: Promise.resolve({ id }) });
    expect((await ask(sharedId, {})).status).toBe(401);
    expect((await ask(sharedId, { "x-auth-request-email": dani.email })).status).toBe(404);
    expect((await ask(sharedId, { "x-auth-request-email": caio.email })).status).toBe(503);
  });

  it("reunião recorrente: desligado não muda nada; ligado preenche o time e respeita quem saiu", async () => {
    const t0 = Date.now();
    const beat = (at: number) => ({ now: new Date(at), baseUrl: "https://aveia.exemplo", onStopped: () => {} });
    const start = (tab: number, at: number) =>
      handleCaptionBatch(database.pool, { ...lia, avatarUrl: null, defaultFolderId: null } as never, parseCaptionBatch({ captions: true, inCall: true, sentAt: at, tab, title: "Piloto", id: 1, command: "start", lines: [] }, at), beat(at));

    const off = await start(201, t0);
    expect((await loadMeetingWithoutAccessCheck(database.pool, off.meetingId!))!.onEndFolderId).toBeNull();

    await saveCapturePreferences(database.pool, lia.id, { recurringSameTeam: true });
    const on = await start(202, t0 + 1000);
    expect((await loadMeetingWithoutAccessCheck(database.pool, on.meetingId!))!.onEndFolderId).toBe(teamId);
    expect(await recurringTeamFor(database.pool, lia.id, "Nova gravação")).toBeNull();

    await database.pool.query("UPDATE folder_members SET removed_at = now() WHERE folder_id = $1 AND user_id = $2", [teamId, lia.id]);
    expect(await recurringTeamFor(database.pool, lia.id, "Piloto")).toBeNull();
  });
});
