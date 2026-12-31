import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { importAliases, readAliasEntries } from "../../scripts/lib/alias-import.mjs";
import { likelyPeople, listMeetingSpeakers, recordSpeakerSources } from "@/lib/meeting-speakers";
import { createMeeting, endMeeting, setMeetingState } from "@/lib/meetings";
import { nameAnonymousSpeakers, type SpeakerNamer } from "@/lib/notes/speakers";
import { queryMeeting, sealWrittenRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };

describe.skipIf(!hasTestDatabase)("apelidos e pedaços do nome ligam a voz à pessoa", () => {
  let database: TestDatabase;
  let dona: Person;
  let otavio: Person;
  let joao: Person;
  let renata: Person;
  let bruno: Person;
  const previousEnv = { ...process.env };

  const assign = async (email: string, id: string, body: unknown) => {
    const route = await import("@/app/api/meetings/[id]/speakers/route");
    const request = new Request(`http://aveia.test/api/meetings/${id}/speakers`, {
      method: "PUT",
      headers: { "x-auth-request-email": email, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return route.PUT(request, { params: Promise.resolve({ id }) });
  };

  const aliases = async (method: "GET" | "PUT", email: string, body?: unknown) => {
    const route = await import("@/app/api/aliases/route");
    const request = new Request("http://aveia.test/api/aliases", {
      method,
      headers: { "x-auth-request-email": email, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return route[method](request, { params: Promise.resolve({}) });
  };

  const meetingWith = async (title: string, label: string, ready = true) => {
    const id = await createMeeting(database.pool, { ownerId: dona.id, title, source: "app" });
    await database.pool.query("INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, 'm1', now(), 'mic', $2, 'bom dia')", [id, dona.name]);
    await sealWrittenRows(database.pool, { meetingId: id });
    await database.pool.query("INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, 't1', now(), 'tab', $2, 'oi')", [id, label]);
    await sealWrittenRows(database.pool, { meetingId: id });
    if (ready) {
      await endMeeting(database.pool, id, "stopped");
      await setMeetingState(database.pool, id, "ready", null);
    }
    return id;
  };

  const spokenAs = async (title: string, name: string) => {
    const id = await meetingWith(title, name);
    await recordSpeakerSources(database.pool, id, { ai: new Map([["Pessoa 1", name]]) });
    return id;
  };

  const identity = async (meetingId: string, speaker: string) => {
    const rows = await queryMeeting(database.pool, "SELECT speaker, user_id, email, origin, user_match, confirmed_at IS NOT NULL AS confirmed FROM meeting_speakers WHERE meeting_id = $1", [meetingId]);
    const found = rows.rows.find((row) => row.speaker === speaker);
    return found && { user_id: found.user_id, email: found.email, origin: found.origin, user_match: found.user_match, confirmed: found.confirmed };
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AI_GATEWAY_API_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    dona = await insertUser(database.pool, "dona.teste@exemplo.com", "Helena Prates");
    otavio = await insertUser(database.pool, "otavio.ferraz@exemplo.com", "Otávio Ferraz Quintela");
    joao = await insertUser(database.pool, "joao.vidal@exemplo.com", "João Vidal");
    renata = await insertUser(database.pool, "renata.duarte@exemplo.com", "Renata Duarte");
    bruno = await insertUser(database.pool, "bruno.duarte@exemplo.com", "Bruno Duarte");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("sobrenome de uma pessoa só liga a voz a ela, mostra o e-mail e segue sem confirmação", async () => {
    const id = await spokenAs("Café", "Quintela");
    expect(await identity(id, "Quintela")).toEqual({ user_id: otavio.id, email: otavio.email, origin: "ai", user_match: "name", confirmed: false });
    const speakers = await listMeetingSpeakers(database.pool, id, { withEmail: true });
    expect(speakers.find((speaker) => speaker.speaker === "Quintela")).toMatchObject({ userId: otavio.id, email: otavio.email, origin: "ai", confirmed: false });
  });

  it("nome que bate com duas pessoas não liga ninguém", async () => {
    const id = await spokenAs("Duas Duartes", "Duarte");
    expect(await identity(id, "Duarte")).toEqual({ user_id: null, email: null, origin: "ai", user_match: null, confirmed: false });
  });

  it("a correção da dona vira apelido aprendido e liga sozinha na reunião seguinte, sem mexer na antiga", async () => {
    const antiga = await spokenAs("Antiga", "Juca");
    const corrigida = await spokenAs("Corrigida", "Juca");
    expect(await identity(corrigida, "Juca")).toMatchObject({ user_id: null, email: null });

    const response = await assign(dona.email, corrigida, { from: "Juca", userId: joao.id });
    expect(response.status).toBe(200);
    const learned = await database.pool.query("SELECT alias, origin, created_by FROM user_aliases WHERE user_id = $1", [joao.id]);
    expect(learned.rows).toEqual([{ alias: "Juca", origin: "learned", created_by: dona.id }]);

    const seguinte = await spokenAs("Seguinte", "Juca");
    expect(await identity(seguinte, "Juca")).toEqual({ user_id: joao.id, email: joao.email, origin: "ai", user_match: "name", confirmed: false });

    expect(await identity(antiga, "Juca")).toEqual({ user_id: null, email: null, origin: "ai", user_match: null, confirmed: false });
    const antigaSpeakers = await listMeetingSpeakers(database.pool, antiga, { withEmail: true });
    expect(antigaSpeakers.find((speaker) => speaker.speaker === "Juca")).toMatchObject({ userId: null, email: null });
  });

  it("não aprende apelido quando a dona tira a voz de outra pessoa da organização", async () => {
    const id = await spokenAs("Troca", "Quintela");
    expect((await assign(dona.email, id, { from: "Quintela", userId: renata.id })).status).toBe(200);
    const learned = await database.pool.query("SELECT count(*)::int AS total FROM user_aliases WHERE user_id = $1", [renata.id]);
    expect(learned.rows[0].total).toBe(0);
  });

  it("o apelido do Slack com grafia um pouco diferente casa com o nome falado", async () => {
    const talita = await insertUser(database.pool, "talita.brum@exemplo.com", "Talita Brum");
    const entries = readAliasEntries({ [talita.email]: "Tattá ✨", "ninguem@exemplo.com": "Fulano", [bruno.email]: "Bruno Duarte" });
    expect(await importAliases(database.pool, entries)).toEqual({ added: 1, already: 0, noUser: 1, skipped: 1 });
    expect((await database.pool.query("SELECT count(*)::int AS total FROM user_aliases WHERE origin = 'slack'")).rows[0].total).toBe(0);
    expect(await importAliases(database.pool, entries, { confirm: true })).toEqual({ added: 1, already: 0, noUser: 1, skipped: 1 });
    expect(await importAliases(database.pool, entries, { confirm: true })).toEqual({ added: 0, already: 1, noUser: 1, skipped: 1 });

    expect((await database.pool.query("SELECT alias FROM user_aliases WHERE user_id = $1", [talita.id])).rows).toEqual([{ alias: "Tattá" }]);

    const id = await spokenAs("Grafia", "Tatá");
    expect(await identity(id, "Tatá")).toEqual({ user_id: talita.id, email: talita.email, origin: "ai", user_match: "name", confirmed: false });
  });

  it("cada pessoa edita os próprios apelidos", async () => {
    expect((await aliases("PUT", bruno.email, { aliases: ["Bruninho", " bruninho ", "Brunão"] })).status).toBe(200);
    const mine = await (await aliases("GET", bruno.email)).json();
    expect(mine.aliases).toHaveLength(2);
    expect(mine.aliases).toEqual(expect.arrayContaining([
      { alias: "Brunão", origin: "self" },
      { alias: "Bruninho", origin: "self" },
    ]));
    expect((await aliases("PUT", bruno.email, { aliases: ["<script>"] })).status).toBe(400);
    expect((await aliases("PUT", bruno.email, { aliases: "Bruninho" })).status).toBe(400);
    expect((await aliases("PUT", bruno.email, { aliases: Array.from({ length: 13 }, (_, index) => `Apelido ${"abcdefghijklm"[index]}`) })).status).toBe(400);
    expect((await aliases("PUT", bruno.email, { aliases: ["Brunão"] })).status).toBe(200);
    expect((await (await aliases("GET", bruno.email)).json()).aliases).toEqual([{ alias: "Brunão", origin: "self" }]);
    expect((await aliases("GET", "alguem@fora.test")).status).toBe(401);

    const id = await spokenAs("Apelido próprio", "Brunao");
    expect(await identity(id, "Brunao")).toMatchObject({ user_id: bruno.id, email: bruno.email });
  });

  it("a IA recebe as pessoas prováveis e escolhe uma delas sem inventar e-mail", async () => {
    const folder = await database.pool.query<{ id: string }>("INSERT INTO folders (name, created_by) VALUES ('Time teste', $1) RETURNING id", [dona.id]);
    await database.pool.query("INSERT INTO folder_members (folder_id, user_id) VALUES ($1, $2), ($1, $3)", [folder.rows[0]!.id, dona.id, bruno.id]);
    const id = await meetingWith("Com IA", "Pessoa 1");
    const candidates = await likelyPeople(database.pool, id);
    expect(candidates[0]).toEqual({ userId: dona.id, name: dona.name, aliases: [] });
    expect(candidates.map((candidate) => candidate.userId)).toEqual(expect.arrayContaining([joao.id, bruno.id, otavio.id]));
    expect(candidates.find((candidate) => candidate.userId === bruno.id)?.aliases).toEqual(["Brunão"]);

    const asked: string[] = [];
    const brunoCode = `P${candidates.findIndex((candidate) => candidate.userId === bruno.id) + 1}`;
    const namer: SpeakerNamer = {
      id: "fake",
      async name({ prompt }) {
        asked.push(prompt);
        return { speakers: [{ label: "Pessoa 1", name: "Bebeto", person: brunoCode }] };
      },
    };
    const naming = await nameAnonymousSpeakers(database.pool, id, namer, candidates);
    expect(asked[0]).toContain("Pessoas prováveis:");
    expect(asked[0]).toContain(`${brunoCode}: Bruno Duarte; apelidos: Brunão`);
    expect(asked[0]).not.toContain("@");
    await recordSpeakerSources(database.pool, id, { ai: naming.names, aiPeople: naming.people });
    expect(await identity(id, "Bebeto")).toEqual({ user_id: bruno.id, email: bruno.email, origin: "ai", user_match: "name", confirmed: false });
  });
});
