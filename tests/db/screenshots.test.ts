import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIMITS } from "@/lib/config";
import { composeNotes, type NotesImage } from "@/lib/notes/generate";
import { createMeeting, endMeeting, moveMeetingToTrash, saveMyNotes } from "@/lib/meetings";
import { listScreenshots } from "@/lib/screenshots";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Headers = Record<string, string>;

const BASE = "http://aveia.test";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);

describe.skipIf(!hasTestDatabase)("prints tiradas pelo app durante a reunião", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  const tokens = { lia: "", caio: "", liaExtension: "" };
  let meetingId: string;
  let trashedId: string;
  let endedLongAgoId: string;
  const previousEnv = { ...process.env };

  const bearer = (token: string): Headers => ({ authorization: `Bearer ${token}` });

  const postScreenshot = async (headers: Headers, id: string, at: number, body: Uint8Array<ArrayBuffer> = JPEG, place = "") => {
    const { POST } = await import("@/app/api/app/meetings/[id]/screenshot/route");
    return POST(new Request(`${BASE}/api/app/meetings/${id}/screenshot?at=${at}${place}`, { method: "POST", headers: { ...headers, "content-type": "image/jpeg" }, body }), {
      params: Promise.resolve({ id }),
    });
  };

  const getScreenshot = async (email: string, id: string, screenshotId: string) => {
    const { GET } = await import("@/app/api/meetings/[id]/screenshots/[screenshotId]/route");
    return GET(new Request(`${BASE}/api/meetings/${id}/screenshots/${screenshotId}`, { headers: { "x-auth-request-email": email } }), {
      params: Promise.resolve({ id, screenshotId }),
    });
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_APP_URL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.caio = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    tokens.liaExtension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
    meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Pelo app", source: "app", extRoomId: "app:print-1", now: new Date(Date.now() - 10 * 60 * 1000) });
    trashedId = await createMeeting(database.pool, { ownerId: lia.id, title: "Na lixeira", source: "app", extRoomId: "app:print-2" });
    await endMeeting(database.pool, trashedId, "stopped");
    await moveMeetingToTrash(database.pool, trashedId);
    endedLongAgoId = await createMeeting(database.pool, { ownerId: lia.id, title: "Antiga", source: "app", extRoomId: "app:print-3", now: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) });
    await endMeeting(database.pool, endedLongAgoId, "stopped", new Date(Date.now() - 2 * 24 * 60 * 60 * 1000));
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("só o token do app de quem gravou entra", async () => {
    const at = Date.now();
    for (const headers of [{ "x-auth-request-email": lia.email }, bearer(tokens.liaExtension), {}]) {
      expect((await postScreenshot(headers, meetingId, at)).status).toBe(401);
    }
    expect((await postScreenshot(bearer(tokens.caio), meetingId, at)).status).toBe(404);
    expect(await listScreenshots(database.pool, meetingId)).toEqual([]);
  });

  it("guarda a print no instante em que foi tirada e repetir o envio não duplica", async () => {
    const at = Date.now() - 60_000;
    const place = `&app=${encodeURIComponent("Google Chrome")}&window=${encodeURIComponent("Painel de vendas\n  - Chrome")}`;
    const first = await postScreenshot(bearer(tokens.lia), meetingId, at, JPEG, place);
    expect(first.status).toBe(200);
    const saved = (await first.json()) as { id: string; duplicate: boolean };
    expect(saved.duplicate).toBe(false);
    const again = (await (await postScreenshot(bearer(tokens.lia), meetingId, at)).json()) as { id: string; duplicate: boolean };
    expect(again).toEqual({ id: saved.id, duplicate: true });
    expect((await postScreenshot(bearer(tokens.lia), meetingId, at + 1, new Uint8Array(PNG))).status).toBe(200);
    const listed = await listScreenshots(database.pool, meetingId);
    expect(listed.map((shot) => shot.at)).toEqual([new Date(at).toISOString(), new Date(at + 1).toISOString()]);
    expect(listed.map((shot) => [shot.app, shot.window])).toEqual([["Google Chrome", "Painel de vendas - Chrome"], ["", ""]]);
  });

  it("recusa o que não é imagem, instante fora da reunião, lixeira e reunião que acabou há mais de um dia", async () => {
    expect((await postScreenshot(bearer(tokens.lia), meetingId, Date.now(), new Uint8Array([1, 2, 3]))).status).toBe(400);
    expect((await postScreenshot(bearer(tokens.lia), meetingId, Date.now() - 60 * 60 * 1000)).status).toBe(400);
    expect((await postScreenshot(bearer(tokens.lia), meetingId, Date.now() + 60 * 60 * 1000)).status).toBe(400);
    expect((await postScreenshot(bearer(tokens.lia), trashedId, Date.now())).status).toBe(400);
    expect((await postScreenshot(bearer(tokens.lia), endedLongAgoId, Date.now() - 2 * 24 * 60 * 60 * 1000)).status).toBe(400);
    const tooBig = new Uint8Array(LIMITS.screenshotBytes + 1);
    tooBig.set(JPEG);
    expect((await postScreenshot(bearer(tokens.lia), meetingId, Date.now() - 5_000, tooBig)).status).toBe(413);
  });

  it("a imagem só sai para quem pode ler a transcrição", async () => {
    const [shot] = await listScreenshots(database.pool, meetingId);
    if (!shot) throw new Error("a print devia estar guardada");
    const own = await getScreenshot(lia.email, meetingId, shot.id);
    expect(own.status).toBe(200);
    expect(own.headers.get("content-type")).toBe("image/jpeg");
    expect(own.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await own.arrayBuffer())).toEqual(JPEG);
    expect((await getScreenshot(caio.email, meetingId, shot.id)).status).toBe(404);
    await database.pool.query("UPDATE meetings SET visibility = 'link', share_transcript = false WHERE id = $1", [meetingId]);
    expect((await getScreenshot(caio.email, meetingId, shot.id)).status).toBe(404);
    await database.pool.query("UPDATE meetings SET share_transcript = true WHERE id = $1", [meetingId]);
    expect((await getScreenshot(caio.email, meetingId, shot.id)).status).toBe(200);
    expect((await getScreenshot(lia.email, meetingId, "nao-e-id")).status).toBe(404);
    expect((await getScreenshot(lia.email, trashedId, shot.id)).status).toBe(404);
  });

  it("as prints vão como imagem para o modelo das notas e o rótulo citado aponta para a print", async () => {
    await saveMyNotes(database.pool, meetingId, "mostrar o painel novo");
    const seen: { prompt: string; images: NotesImage[] }[] = [];
    const model = {
      id: "modelo-de-teste",
      async generate(input: { system: string; prompt: string; images?: NotesImage[] }) {
        seen.push({ prompt: input.prompt, images: input.images ?? [] });
        return { summary: "Painel novo.", sections: [{ title: "Pontos", items: [{ text: "O painel mostrou 42 escolas [P2]", fromMyNotes: true }] }], tasks: [] };
      },
    };
    const notes = await composeNotes(database.pool, meetingId, { name: "Simples", context: "", sections: [{ title: "Pontos", instruction: "" }] }, model);
    const listed = await listScreenshots(database.pool, meetingId);
    expect(seen[0]?.images.map((image) => image.label)).toEqual(["P1", "P2"]);
    expect(seen[0]?.images.map((image) => image.mime)).toEqual(["image/jpeg", "image/png"]);
    expect(seen[0]?.prompt).toContain("<prints_da_tela>");
    expect(seen[0]?.prompt).toContain('no app Google Chrome, janela "Painel de vendas - Chrome"');
    expect(notes.prints).toEqual({ P1: listed[0]?.id, P2: listed[1]?.id });
    expect(notes.sections[0]?.items[0]?.text).toBe("O painel mostrou 42 escolas [P2]");
  });

  it("o app do computador recebe as prints na nota e baixa a imagem com o próprio token", async () => {
    const listed = await listScreenshots(database.pool, meetingId);
    await database.pool.query("UPDATE notes SET generated = $2 WHERE meeting_id = $1", [
      meetingId,
      JSON.stringify({ summary: "Painel.", sections: [{ title: "Pontos", items: [{ text: "Painel [P1]", fromMyNotes: false }] }], tasks: [], prints: { P1: listed[0]?.id } }),
    ]);
    const { GET: note } = await import("@/app/api/app/meetings/[id]/note/route");
    const view = (await (
      await note(new Request(`${BASE}/api/app/meetings/${meetingId}/note`, { headers: bearer(tokens.lia) }), { params: Promise.resolve({ id: meetingId }) })
    ).json()) as { screenshots: { id: string; app: string }[]; generated: { prints: Record<string, string> } };
    expect(view.screenshots.map((shot) => shot.id)).toEqual(listed.map((shot) => shot.id));
    expect(view.screenshots[0]?.app).toBe("Google Chrome");
    expect(view.generated.prints).toEqual({ P1: listed[0]?.id });

    const { GET: image } = await import("@/app/api/app/meetings/[id]/screenshots/[screenshotId]/route");
    const download = (headers: Headers, id: string) =>
      image(new Request(`${BASE}/api/app/meetings/${meetingId}/screenshots/${id}`, { headers }), { params: Promise.resolve({ id: meetingId, screenshotId: id }) });
    const shotId = listed[0]?.id ?? "";
    const own = await download(bearer(tokens.lia), shotId);
    expect(own.status).toBe(200);
    expect(new Uint8Array(await own.arrayBuffer())).toEqual(JPEG);
    expect((await download(bearer(tokens.liaExtension), shotId)).status).toBe(401);
    await database.pool.query("UPDATE meetings SET visibility = 'private' WHERE id = $1", [meetingId]);
    expect((await download(bearer(tokens.caio), shotId)).status).toBe(404);
  });
});
