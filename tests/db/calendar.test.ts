import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agendaDay, forgetAccess, loadAgendaForDay, loadFullDay, loadTodayAgenda } from "@/lib/calendar/agenda";
import { dropConnection, readConnection, saveConnection } from "@/lib/calendar/connections";
import type { Fetcher } from "@/lib/calendar/google";
import { seal } from "@/lib/calendar/seal";
import { createFolder, listFolderMembers } from "@/lib/folders";
import { findUserByEmail, setAvatar } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

const NOW = new Date("2026-10-07T17:00:00Z");
const settings = { clientId: "client-id", clientSecret: "client-secret", sealKey: randomBytes(32) };

function google(answers: { token: [number, unknown]; events?: [number, unknown] }): { fetcher: Fetcher; calls: string[] } {
  const calls: string[] = [];
  const fetcher: Fetcher = async (url) => {
    calls.push(new URL(url).pathname);
    const [status, body] = url.includes("/token") ? answers.token : (answers.events ?? [200, { items: [] }]);
    return new Response(JSON.stringify(body), { status });
  };
  return { fetcher, calls };
}

describe.skipIf(!hasTestDatabase)("agenda de hoje pelo banco", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let caio: { id: string; email: string; name: string };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
  });

  afterAll(async () => {
    await database.drop();
  });

  it("sem credencial no servidor a agenda nem aparece", async () => {
    expect(await loadTodayAgenda(database.pool, lia.id, null, NOW)).toEqual({ state: "unavailable" });
  });

  it("quem não conectou vê o convite e o Google não é chamado", async () => {
    const { fetcher, calls } = google({ token: [200, {}] });
    expect(await loadTodayAgenda(database.pool, lia.id, settings, NOW, fetcher)).toEqual({ state: "disconnected" });
    expect(calls).toEqual([]);
  });

  it("guarda o acesso fechado, lê os eventos do dia e reaproveita o acesso enquanto vale", async () => {
    await saveConnection(database.pool, lia.id, lia.email, seal("refresh-lia", settings.sealKey));
    const stored = await database.pool.query<{ refresh_token_sealed: string }>("SELECT refresh_token_sealed FROM calendar_connections WHERE user_id = $1", [lia.id]);
    expect(stored.rows[0]?.refresh_token_sealed).not.toContain("refresh-lia");
    const { fetcher, calls } = google({
      token: [200, { access_token: "acesso", expires_in: 3600 }],
      events: [200, { items: [{ id: "1", summary: "Planejamento", start: { dateTime: "2026-10-07T18:00:00Z" }, end: { dateTime: "2026-10-07T19:00:00Z" }, hangoutLink: "https://meet.google.com/abc-defg-hij" }] }],
    });
    forgetAccess(lia.id);
    const agenda = await loadTodayAgenda(database.pool, lia.id, settings, NOW, fetcher);
    expect(agenda).toMatchObject({ state: "ready", googleEmail: lia.email, items: [{ title: "Planejamento", joinKind: "meet", moment: "later" }] });
    await loadTodayAgenda(database.pool, lia.id, settings, NOW, fetcher);
    expect(calls.filter((path) => path === "/token")).toHaveLength(1);
    expect(await loadTodayAgenda(database.pool, caio.id, settings, NOW, fetcher)).toEqual({ state: "disconnected" });
  });

  it("reads the events of the day the agenda is showing", async () => {
    await saveConnection(database.pool, lia.id, lia.email, seal("refresh-lia", settings.sealKey));
    const asked: URL[] = [];
    const fetcher: Fetcher = async (url) => {
      if (url.includes("/token")) return new Response(JSON.stringify({ access_token: "acesso", expires_in: 3600 }), { status: 200 });
      asked.push(new URL(url));
      const start = "2026-10-08T13:00:00Z";
      return new Response(JSON.stringify({ items: [{ id: "2", summary: "Daily", start: { dateTime: start }, end: { dateTime: "2026-10-08T13:15:00Z" }, hangoutLink: "https://meet.google.com/abc-defg-hij" }] }), { status: 200 });
    };
    forgetAccess(lia.id);
    const agenda = await loadAgendaForDay(database.pool, lia.id, settings, agendaDay(NOW, 1), NOW, fetcher);
    expect(agenda).toMatchObject({ state: "ready", items: [{ title: "Daily", moment: "later" }] });
    expect(asked[0]?.searchParams.get("timeMin")).toBe("2026-10-08T03:00:00.000Z");
    expect(asked[0]?.searchParams.get("timeMax")).toBe("2026-10-09T03:00:00.000Z");
  });

  it("o dia inteiro junta as agendas marcadas quando a pessoa deu a permissão da lista", async () => {
    await saveConnection(database.pool, lia.id, lia.email, seal("refresh-lia", settings.sealKey));
    const asked: string[] = [];
    const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const fetcher = (scope: string): Fetcher => async (url) => {
      const path = new URL(url).pathname;
      asked.push(path);
      if (path === "/token") return answer(200, { access_token: "acesso", expires_in: 3600, scope });
      if (path.endsWith("/calendarList")) return answer(200, { items: [{ id: "lia@exemplo.com", primary: true, selected: true, accessRole: "owner" }, { id: "pessoal@exemplo.com", selected: true, accessRole: "reader" }, { id: "quebrada@exemplo.com", selected: true, accessRole: "reader" }] });
      if (path.includes("quebrada")) return answer(500, {});
      if (path.includes("pessoal")) return answer(200, { items: [{ id: "p", summary: "Dentista", start: { dateTime: "2026-10-07T20:00:00Z" }, end: { dateTime: "2026-10-07T21:00:00Z" } }] });
      return answer(200, { items: [{ id: "1", summary: "Planejamento", start: { dateTime: "2026-10-07T18:00:00Z" }, end: { dateTime: "2026-10-07T19:00:00Z" }, hangoutLink: "https://meet.google.com/abc-defg-hij" }] });
    };
    forgetAccess(lia.id);
    const full = await loadFullDay(database.pool, lia.id, settings, NOW, fetcher("openid https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.calendarlist.readonly"));
    expect(full).toMatchObject({ state: "ready", allCalendars: true, items: [{ title: "Planejamento", remind: true }, { title: "Dentista", remind: false, joinUrl: "" }] });
    forgetAccess(lia.id);
    asked.length = 0;
    const old = await loadFullDay(database.pool, lia.id, settings, NOW, fetcher("openid https://www.googleapis.com/auth/calendar.events.readonly"));
    expect(old).toMatchObject({ state: "ready", allCalendars: false, items: [{ title: "Planejamento" }] });
    expect(asked.some((path) => path.endsWith("/calendarList"))).toBe(false);
    forgetAccess(lia.id);
  });

  it("guarda a foto de perfil que o Google manda ao renovar o acesso", async () => {
    const idToken = `x.${Buffer.from(JSON.stringify({ email: lia.email, email_verified: true, picture: "https://lh3.googleusercontent.com/a/lia=s96-c" })).toString("base64url")}.y`;
    const { fetcher } = google({ token: [200, { access_token: "acesso", expires_in: 3600, id_token: idToken }] });
    forgetAccess(lia.id);
    await loadTodayAgenda(database.pool, lia.id, settings, NOW, fetcher);
    expect((await findUserByEmail(database.pool, lia.email))?.avatarUrl).toBe("https://lh3.googleusercontent.com/a/lia=s96-c");
    expect((await listFolderMembers(database.pool, await createFolder(database.pool, lia.id, "Fotos")))[0]?.avatarUrl).toBe("https://lh3.googleusercontent.com/a/lia=s96-c");
    await setAvatar(database.pool, lia.id, null);
    expect((await findUserByEmail(database.pool, lia.email))?.avatarUrl).toBeNull();
  });

  it("Google fora do ar mantém a conexão e avisa que falhou", async () => {
    forgetAccess(lia.id);
    const { fetcher } = google({ token: [503, {}] });
    expect(await loadTodayAgenda(database.pool, lia.id, settings, NOW, fetcher)).toEqual({ state: "failed", googleEmail: lia.email });
    expect(await readConnection(database.pool, lia.id)).not.toBeNull();
  });

  it("permissão retirada no Google apaga a conexão e volta o convite", async () => {
    forgetAccess(lia.id);
    const { fetcher } = google({ token: [400, { error: "invalid_grant" }] });
    expect(await loadTodayAgenda(database.pool, lia.id, settings, NOW, fetcher)).toEqual({ state: "disconnected" });
    expect(await readConnection(database.pool, lia.id)).toBeNull();
  });

  it("chave trocada no servidor apaga a conexão que não abre mais", async () => {
    await saveConnection(database.pool, caio.id, caio.email, seal("refresh-caio", randomBytes(32)));
    expect(await loadTodayAgenda(database.pool, caio.id, settings, NOW)).toEqual({ state: "disconnected" });
    expect(await readConnection(database.pool, caio.id)).toBeNull();
  });

  it("desconectar apaga a linha, e apagar a pessoa leva a conexão junto", async () => {
    await saveConnection(database.pool, lia.id, lia.email, seal("refresh-lia", settings.sealKey));
    await dropConnection(database.pool, lia.id);
    expect(await readConnection(database.pool, lia.id)).toBeNull();
    const temp = await insertUser(database.pool, "temp.pessoa@exemplo.com", "Temp Pessoa");
    await saveConnection(database.pool, temp.id, temp.email, seal("x", settings.sealKey));
    await database.pool.query("DELETE FROM users WHERE id = $1", [temp.id]);
    const left = await database.pool.query("SELECT 1 FROM calendar_connections WHERE user_id = $1", [temp.id]);
    expect(left.rowCount).toBe(0);
  });
});
