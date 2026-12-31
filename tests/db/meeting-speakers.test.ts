import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../../scripts/lib/migration-runner.mjs";
import { fillMissingSpeakers, recordSpeakerSources } from "@/lib/meeting-speakers";
import { noteParticipants } from "@/lib/meeting-participants";
import { createMeeting, endMeeting, listSpeakers, saveGeneratedNotes, setMeetingSharing, setMeetingState } from "@/lib/meetings";
import { queryMeeting, sealWrittenRows } from "../helpers/content";
import { createEmptyTestDatabase, createMigratedTestDatabase, hasTestDatabase, insertUser, MIGRATIONS_DIRECTORY, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };

describe.skipIf(!hasTestDatabase)("quem é cada pessoa que fala", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let nadia: Person;
  const previousEnv = { ...process.env };

  const call = async (method: "GET" | "PUT", email: string, id: string, body?: unknown) => {
    const route = await import("@/app/api/meetings/[id]/speakers/route");
    const request = new Request(`http://aveia.test/api/meetings/${id}/speakers`, {
      method,
      headers: { "x-auth-request-email": email, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return route[method](request, { params: Promise.resolve({ id }) });
  };

  const search = async (email: string, query: string) => {
    const { GET } = await import("@/app/api/people/route");
    return GET(new Request(`http://aveia.test/api/people?q=${encodeURIComponent(query)}`, { headers: { "x-auth-request-email": email } }), { params: Promise.resolve({}) });
  };

  const line = async (meetingId: string, key: string, source: string, speaker: string, seconds: number, text: string) => {
    await database.pool.query("INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, $2, now() - make_interval(secs => $3), $4, $5, $6)", [
      meetingId,
      key,
      600 - seconds,
      source,
      speaker,
      text,
    ]);
    await sealWrittenRows(database.pool, { meetingId });
  };

  const identities = async (meetingId: string) =>
    (
      await queryMeeting(database.pool, "SELECT speaker, original_label, user_id, email, origin, user_match, meet_participant_id, confirmed_at IS NOT NULL AS confirmed FROM meeting_speakers WHERE meeting_id = $1", [
        meetingId,
      ])
    ).rows.sort((first, second) => first.speaker.localeCompare(second.speaker));

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AI_GATEWAY_API_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    nadia = await insertUser(database.pool, "nadia.kessler@exemplo.com", "Nadia Kessler");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("guarda quem gravou, os nomes do Meet e os da IA, sem inventar e-mail", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Retro", source: "app" });
    await line(id, "m1", "mic", "Lia Moreira", 1, "bom dia");
    await line(id, "t1", "tab", "Nadia Kessler", 2, "oi");
    await line(id, "t2", "tab", "Bia", 3, "tudo bem");
    await line(id, "t3", "tab", "Pessoa 3", 4, "sem nome");
    const written = await recordSpeakerSources(database.pool, id, {
      meet: { byLabel: new Map([["Pessoa 1", "Nadia Kessler"]]), byKey: new Map(), participants: new Map([["Nadia Kessler", "spaces/x/devices/7"]]) },
      ai: new Map([["Pessoa 2", "Bia"]]),
    });
    expect(written).toBe(3);
    expect(await identities(id)).toEqual([
      { speaker: "Bia", original_label: "Pessoa 2", user_id: null, email: null, origin: "ai", user_match: null, meet_participant_id: null, confirmed: false },
      { speaker: "Lia Moreira", original_label: null, user_id: lia.id, email: lia.email, origin: "recorder", user_match: "email", meet_participant_id: null, confirmed: false },
      { speaker: "Nadia Kessler", original_label: "Pessoa 1", user_id: nadia.id, email: nadia.email, origin: "meet", user_match: "name", meet_participant_id: "spaces/x/devices/7", confirmed: false },
    ]);
  });

  it("quem escreve no chat do Meet e quem aparece nos turnos de fala viram pessoa com e-mail", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Chat", source: "audio" });
    await line(id, "m1", "mic", "Lia Moreira", 1, "bom dia");
    await line(id, "c1", "chat", "Caio Tavares", 2, "link da planilha");
    await line(id, "c2", "chat", "Você", 3, "valeu");
    await recordSpeakerSources(database.pool, id, {
      meet: { byLabel: new Map(), byKey: new Map(), participants: new Map([["Nadia Kessler", "spaces/x/devices/9"], ["Caio Tavares", "spaces/x/devices/3"]]) },
    });
    expect(await identities(id)).toEqual([
      { speaker: "Caio Tavares", original_label: null, user_id: caio.id, email: caio.email, origin: "meet", user_match: "name", meet_participant_id: "spaces/x/devices/3", confirmed: false },
      { speaker: "Lia Moreira", original_label: null, user_id: lia.id, email: lia.email, origin: "recorder", user_match: "email", meet_participant_id: null, confirmed: false },
      { speaker: "Nadia Kessler", original_label: null, user_id: nadia.id, email: nadia.email, origin: "meet", user_match: "name", meet_participant_id: "spaces/x/devices/9", confirmed: false },
    ]);
    const owner = await (await call("GET", lia.email, id)).json();
    expect(owner.speakers.map((speaker: { speaker: string; email: string | null }) => [speaker.speaker, speaker.email])).toEqual([
      ["Lia Moreira", lia.email],
      ["Caio Tavares", caio.email],
      ["Você", null],
    ]);
  });

  it("reunião antiga ganha só a linha que falta ao abrir, sem mexer em correção nem chutar homônimo", async () => {
    const xara = await insertUser(database.pool, "caio.outro@exemplo.com", "Caio  Távares");
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Antiga", source: "audio" });
    await line(id, "m1", "mic", "Lia Moreira", 1, "começando");
    await line(id, "c1", "chat", "Nadia Kessler", 2, "oi");
    await line(id, "c2", "chat", "Caio Tavares", 3, "cheguei");
    await line(id, "c3", "caption", "Bia", 4, "e eu");
    await database.pool.query(
      "INSERT INTO meeting_speakers (meeting_id, speaker, email, origin, confirmed_by, confirmed_at) VALUES ($1, 'Bia', 'bia@fora.test', 'manual', $2, now())",
      [id, lia.id],
    );
    await sealWrittenRows(database.pool, { meetingId: id });
    expect(await fillMissingSpeakers(database.pool, id)).toBe(2);
    expect(await fillMissingSpeakers(database.pool, id)).toBe(0);
    const rows = await identities(id);
    expect(rows.find((row) => row.speaker === "Bia")).toMatchObject({ email: "bia@fora.test", origin: "manual", confirmed: true });
    expect(rows.find((row) => row.speaker === "Nadia Kessler")).toMatchObject({ user_id: nadia.id, email: nadia.email, origin: "meet", user_match: "name" });
    expect(rows.find((row) => row.speaker === "Caio Tavares")).toMatchObject({ user_id: null, email: null, origin: "meet" });
    expect(rows.some((row) => row.speaker === "Lia Moreira")).toBe(false);
    await database.pool.query("DELETE FROM users WHERE id = $1", [xara.id]);
  });

  it("a dona corrige, escolhe pessoa da organização ou digita alguém de fora, e a nota acompanha", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Piloto", source: "app" });
    await line(id, "m1", "mic", "Lia Moreira", 1, "quem fecha a lista?");
    await line(id, "t1", "tab", "Pessoa 1", 2, "eu fecho");
    await line(id, "t2", "tab", "Pessoa 2", 3, "eu reviso");
    await endMeeting(database.pool, id, "stopped");
    await setMeetingState(database.pool, id, "ready", null);
    await saveGeneratedNotes(
      database.pool,
      id,
      {
        summary: "Pessoa 1 fecha a lista e Pessoa 2 revisa.",
        sections: [{ title: "Lista", items: [{ text: "**Pessoa 1** assumiu, não a Pessoa 12.", mine: false }] }],
        templateName: "Reunião de time",
        model: "fake",
        tasks: [{ id: "0123456789abcdef", text: "Fechar a lista", owner: "Pessoa 1", kind: "explicit", mine: false }],
      },
      null,
    );

    expect((await call("PUT", caio.email, id, { from: "Pessoa 1", userId: caio.id })).status).toBe(404);
    expect((await call("PUT", lia.email, id, { from: "Pessoa 9", userId: caio.id })).status).toBe(404);
    expect((await call("PUT", lia.email, id, { from: "Pessoa 1", name: "  " })).status).toBe(400);
    expect((await call("PUT", lia.email, id, { from: "Pessoa 1", userId: "00000000-0000-4000-8000-000000000000" })).status).toBe(400);
    expect((await call("PUT", lia.email, id, { from: "Pessoa 2", name: "Rui Prado", email: "não é e-mail" })).status).toBe(400);

    const chosen = await call("PUT", lia.email, id, { from: "Pessoa 1", userId: caio.id });
    expect(chosen.status).toBe(200);
    expect(await chosen.json()).toMatchObject({ renamed: 1, notesChanged: true });
    const outside = await call("PUT", lia.email, id, { from: "Pessoa 2", name: "Rui Prado", email: "Rui@Fora.test" });
    expect(await outside.json()).toMatchObject({ renamed: 1, notesChanged: true });

    const lines = await queryMeeting(database.pool, "SELECT key, speaker FROM transcript_lines WHERE meeting_id = $1 ORDER BY key", [id]);
    expect(lines.rows).toEqual([
      { key: "m1", speaker: "Lia Moreira" },
      { key: "t1", speaker: "Caio Tavares" },
      { key: "t2", speaker: "Rui Prado" },
    ]);
    const note = (await queryMeeting(database.pool, "SELECT generated FROM notes WHERE meeting_id = $1", [id])).rows[0]!.generated;
    expect(note.summary).toBe("Caio Tavares fecha a lista e Rui Prado revisa.");
    expect(note.sections[0].items[0].text).toBe("**Caio Tavares** assumiu, não a Pessoa 12.");
    expect(note.tasks[0].owner).toBe("Caio Tavares");
    expect((await identities(id)).filter((row) => row.speaker !== "Lia Moreira")).toEqual([
      { speaker: "Caio Tavares", original_label: "Pessoa 1", user_id: caio.id, email: caio.email, origin: "manual", user_match: "email", meet_participant_id: null, confirmed: true },
      { speaker: "Rui Prado", original_label: "Pessoa 2", user_id: null, email: "rui@fora.test", origin: "manual", user_match: null, meet_participant_id: null, confirmed: true },
    ]);

    await recordSpeakerSources(database.pool, id, { meet: { byLabel: new Map([["Pessoa 1", "Caio Tavares"]]), byKey: new Map(), participants: new Map() }, attendees: [{ name: "Caio Tavares", email: "outro@exemplo.com" }] });
    expect((await identities(id)).find((row) => row.speaker === "Caio Tavares")).toMatchObject({ origin: "manual", email: caio.email, confirmed: true });

    const owner = await (await call("GET", lia.email, id)).json();
    expect(owner.speakers).toEqual([
      { speaker: "Lia Moreira", anonymous: false, userId: lia.id, avatarUrl: null, email: lia.email, origin: "recorder", confirmed: false, voice: null },
      { speaker: "Caio Tavares", anonymous: false, userId: caio.id, avatarUrl: null, email: caio.email, origin: "manual", confirmed: true, voice: null },
      { speaker: "Rui Prado", anonymous: false, userId: null, avatarUrl: null, email: "rui@fora.test", origin: "manual", confirmed: true, voice: null },
    ]);
  });

  it("quem só lê pelo link vê os nomes sem e-mail, e sem a transcrição não vê ninguém", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Aberta", source: "app" });
    await line(id, "t1", "tab", "Pessoa 1", 1, "oi");
    await endMeeting(database.pool, id, "stopped");
    await setMeetingState(database.pool, id, "ready", null);
    await call("PUT", lia.email, id, { from: "Pessoa 1", userId: caio.id });

    await setMeetingSharing(database.pool, id, { visibility: "link", folderId: null, shareTranscript: false });
    expect(await (await call("GET", nadia.email, id)).json()).toEqual({ speakers: [] });
    await setMeetingSharing(database.pool, id, { visibility: "link", folderId: null, shareTranscript: true });
    const reader = await (await call("GET", nadia.email, id)).json();
    expect(reader.speakers).toEqual([{ speaker: "Caio Tavares", anonymous: false, userId: caio.id, avatarUrl: null, email: null, origin: "manual", confirmed: true, voice: null }]);
    expect((await call("PUT", nadia.email, id, { from: "Caio Tavares", name: "Outro" })).status).toBe(403);
  });

  it("não deixa corrigir enquanto grava", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "No ar", source: "app" });
    await line(id, "t1", "tab", "Pessoa 1", 1, "oi");
    expect((await call("PUT", lia.email, id, { from: "Pessoa 1", name: "Caio" })).status).toBe(400);
  });

  it("lists the microphone and the tab of a recording as voices without a name", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Sala", source: "audio", audioSources: ["mic", "tab"] });
    await line(id, "m1", "mic", "Microfone", 2, "bom dia");
    await line(id, "t1", "tab", "Som da aba", 1, "oi");
    const { listMeetingSpeakers } = await import("@/lib/meeting-speakers");
    const speakers = await listMeetingSpeakers(database.pool, id, { withEmail: true });
    expect(speakers.map(({ speaker, anonymous }) => ({ speaker, anonymous })).sort((a, b) => a.speaker.localeCompare(b.speaker))).toEqual([
      { speaker: "Microfone", anonymous: true },
      { speaker: "Som da aba", anonymous: true },
    ]);
  });

  it("merges two voices of the same person, keeps the known name and moves the lines and the note", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Voz partida", source: "app" });
    await line(id, "m1", "mic", "Lia Moreira", 1, "vamos começar");
    await line(id, "m2", "mic", "Pessoa 3", 2, "e o prazo?");
    await line(id, "t1", "tab", "Pessoa 1", 3, "sexta");
    await line(id, "t2", "tab", "Pessoa 2", 4, "pode ser sexta");
    await endMeeting(database.pool, id, "stopped");
    await setMeetingState(database.pool, id, "ready", null);
    await saveGeneratedNotes(
      database.pool,
      id,
      {
        summary: "Pessoa 3 perguntou do prazo e Pessoa 2 topou sexta.",
        sections: [],
        templateName: "Reunião de time",
        model: "fake",
        tasks: [{ id: "0123456789abcdef", text: "Fechar o prazo", owner: "Pessoa 2", kind: "explicit", mine: false }],
      },
      null,
    );
    await recordSpeakerSources(database.pool, id, {});

    expect((await call("PUT", lia.email, id, { from: "Pessoa 3", into: "Pessoa 3" })).status).toBe(400);
    expect((await call("PUT", lia.email, id, { from: "Pessoa 3", into: "Pessoa 9" })).status).toBe(404);
    expect((await call("PUT", caio.email, id, { from: "Pessoa 3", into: "Lia Moreira" })).status).toBe(404);

    const known = await call("PUT", lia.email, id, { from: "Lia Moreira", into: "Pessoa 3" });
    expect(known.status).toBe(200);
    expect(await known.json()).toMatchObject({ renamed: 1, notesChanged: true, kept: "Lia Moreira" });
    const unknown = await call("PUT", lia.email, id, { from: "Pessoa 2", into: "Pessoa 1" });
    const merged = await unknown.json();
    expect(merged).toMatchObject({ renamed: 1, notesChanged: true, kept: "Pessoa 1" });
    expect(merged.speakers.map((speaker: { speaker: string }) => speaker.speaker)).toEqual(["Lia Moreira", "Pessoa 1"]);

    const lines = await queryMeeting(database.pool, "SELECT key, speaker FROM transcript_lines WHERE meeting_id = $1 ORDER BY key", [id]);
    expect(lines.rows).toEqual([
      { key: "m1", speaker: "Lia Moreira" },
      { key: "m2", speaker: "Lia Moreira" },
      { key: "t1", speaker: "Pessoa 1" },
      { key: "t2", speaker: "Pessoa 1" },
    ]);
    const note = (await queryMeeting(database.pool, "SELECT generated FROM notes WHERE meeting_id = $1", [id])).rows[0]!.generated;
    expect(note.summary).toBe("Lia Moreira perguntou do prazo e Pessoa 1 topou sexta.");
    expect(note.tasks[0].owner).toBe("Pessoa 1");
    expect(await identities(id)).toEqual([
      { speaker: "Lia Moreira", original_label: null, user_id: lia.id, email: lia.email, origin: "recorder", user_match: "email", meet_participant_id: null, confirmed: false },
    ]);
  });

  it("acha gente da organização pelo nome sem acento ou pelo e-mail", async () => {
    await insertUser(database.pool, "taina.moura@exemplo.com", "Tainá Moura");
    const byName = await (await search(lia.email, "taina")).json();
    expect(byName.people.map((person: { name: string }) => person.name)).toEqual(["Tainá Moura"]);
    const byEmail = await (await search(lia.email, "CAIO.tav")).json();
    expect(byEmail.people).toEqual([{ userId: caio.id, name: "Caio Tavares", email: caio.email, avatarUrl: null }]);
    expect((await (await search(lia.email, "c")).json()).people).toEqual([]);
    expect((await (await search(lia.email, "%")).json()).people).toEqual([]);
    expect((await search("alguem@fora.test", "caio")).status).toBe(401);
  });

  const directoryPerson = (email: string, name: string) =>
    database.pool.query("INSERT INTO directory_people (email, name) VALUES ($1, $2) ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name", [email, name]);

  it("links names that came ready in the call audio through the Google directory and joins the owner's own voice", async () => {
    const nina = await insertUser(database.pool, "nina.souza@exemplo.com", "Nina");
    await directoryPerson("nina.souza@exemplo.com", "Nina Souza");
    await directoryPerson("heloisa.bastos@exemplo.com", "Heloísa Bastos");
    await directoryPerson("joao.prado@exemplo.com", "João Prado");
    await directoryPerson("joao.b@exemplo.com", "Joao Prado");
    const id = await createMeeting(database.pool, { ownerId: nina.id, title: "Naming", source: "app" });
    await line(id, "m1", "mic", "Nina", 1, "começando");
    await line(id, "t1", "tab", "Nina Souza", 2, "eu de novo pela aba");
    await line(id, "t2", "tab", "Heloísa Bastos", 3, "oi");
    await line(id, "t3", "tab", "João Prado", 4, "bom dia");
    await line(id, "t4", "tab", "Som da aba", 5, "todo mundo junto");
    expect(await fillMissingSpeakers(database.pool, id)).toBe(3);
    expect(await fillMissingSpeakers(database.pool, id)).toBe(0);
    expect(await identities(id)).toEqual([
      { speaker: "Heloísa Bastos", original_label: null, user_id: null, email: "heloisa.bastos@exemplo.com", origin: "ai", user_match: "name", meet_participant_id: null, confirmed: false },
      { speaker: "João Prado", original_label: null, user_id: null, email: null, origin: "ai", user_match: null, meet_participant_id: null, confirmed: false },
      { speaker: "Nina Souza", original_label: null, user_id: nina.id, email: "nina.souza@exemplo.com", origin: "ai", user_match: "name", meet_participant_id: null, confirmed: false },
    ]);
    const people = await noteParticipants(
      database.pool,
      { id, speakers: await listSpeakers(database.pool, id), ownerId: nina.id, ownerName: "Nina", ownerEmail: nina.email, ownerAvatarUrl: null },
      { id: nina.id, email: nina.email },
      true,
    );
    expect(people.map((person) => [person.name, person.email])).toEqual([
      ["Nina", "nina.souza@exemplo.com"],
      ["Heloísa Bastos", "heloisa.bastos@exemplo.com"],
      ["João Prado", null],
    ]);
  });

  it("copies who is who from the recording the transcript was delivered from", async () => {
    const source = await createMeeting(database.pool, { ownerId: caio.id, title: "Mesma chamada", source: "app" });
    const copy = await createMeeting(database.pool, { ownerId: lia.id, title: "Mesma chamada", source: "app" });
    await database.pool.query("UPDATE meetings SET capture_of = $2 WHERE id = $1", [copy, source]);
    for (const meeting of [source, copy]) {
      await line(meeting, "m1", "mic", "Caio Tavares", 1, "oi");
      await line(meeting, "t1", "tab", "Nadia Kessler", 2, "bom dia");
      await line(meeting, "t2", "tab", "Bia", 3, "tudo bem");
    }
    await database.pool.query(
      `INSERT INTO meeting_speakers (meeting_id, speaker, user_id, email, origin, user_match) VALUES
       ($1, 'Caio Tavares', $2, $3, 'recorder', 'email'),
       ($1, 'Nadia Kessler', NULL, 'nadia.pessoal@fora.test', 'manual', NULL),
       ($1, 'Bia', NULL, NULL, 'ai', NULL)`,
      [source, caio.id, caio.email],
    );
    await sealWrittenRows(database.pool, { meetingId: source });
    await database.pool.query("INSERT INTO meeting_speakers (meeting_id, speaker, origin) VALUES ($1, 'Caio Tavares', 'ai')", [copy]);
    await sealWrittenRows(database.pool, { meetingId: copy });
    expect(await fillMissingSpeakers(database.pool, copy)).toBe(3);
    expect(await fillMissingSpeakers(database.pool, copy)).toBe(0);
    expect(await identities(copy)).toEqual([
      { speaker: "Bia", original_label: null, user_id: null, email: null, origin: "ai", user_match: null, meet_participant_id: null, confirmed: false },
      { speaker: "Caio Tavares", original_label: null, user_id: caio.id, email: caio.email, origin: "recorder", user_match: "email", meet_participant_id: null, confirmed: false },
      { speaker: "Nadia Kessler", original_label: null, user_id: null, email: "nadia.pessoal@fora.test", origin: "manual", user_match: null, meet_participant_id: null, confirmed: false },
    ]);
  });

  it("fills an old row without a person once the directory knows the name and leaves confirmed rows alone", async () => {
    await directoryPerson("pedro.couto@exemplo.com", "Pedro Couto");
    await directoryPerson("rafa.lima@exemplo.com", "Rafa Lima");
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Antiga do Meet", source: "audio" });
    await line(id, "c1", "caption", "Pedro Couto", 1, "oi");
    await line(id, "c2", "caption", "Rafa Lima", 2, "eu também");
    await database.pool.query(
      `INSERT INTO meeting_speakers (meeting_id, speaker, origin, confirmed_by, confirmed_at) VALUES
       ($1, 'Pedro Couto', 'meet', NULL, NULL),
       ($1, 'Rafa Lima', 'manual', $2, now())`,
      [id, lia.id],
    );
    await sealWrittenRows(database.pool, { meetingId: id });
    expect(await fillMissingSpeakers(database.pool, id)).toBe(1);
    const rows = await identities(id);
    expect(rows.find((row) => row.speaker === "Pedro Couto")).toMatchObject({ email: "pedro.couto@exemplo.com", origin: "meet", user_match: "name" });
    expect(rows.find((row) => row.speaker === "Rafa Lima")).toMatchObject({ email: null, origin: "manual", confirmed: true });
  });
});

describe.skipIf(!hasTestDatabase)("reuniões que já existiam antes da tabela de quem fala", () => {
  it("a migration entra sem mexer nas falas e a reunião antiga segue legível", async () => {
    const database = await createEmptyTestDatabase();
    const before = await mkdtemp(path.join(tmpdir(), "aveia-migrations-"));
    try {
      await cp(MIGRATIONS_DIRECTORY, before, { recursive: true, filter: (source) => !source.endsWith("016_meeting_speakers.sql") });
      await runMigrations({ pool: database.pool, directory: before });
      const owner = await insertUser(database.pool, "nina.souza@exemplo.com", "Nina Souza");
      const id = await createMeeting(database.pool, { ownerId: owner.id, title: "Antiga", source: "audio" });
      await database.pool.query("INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, 'a', now(), 'tab', 'Pessoa 1', 'fala antiga')", [id]);
      await runMigrations({ pool: database.pool, directory: MIGRATIONS_DIRECTORY });
      await sealWrittenRows(database.pool, { meetingId: id });
      const lines = await queryMeeting(database.pool, "SELECT speaker, text FROM transcript_lines WHERE meeting_id = $1", [id]);
      expect(lines.rows).toEqual([{ speaker: "Pessoa 1", text: "fala antiga" }]);
      expect((await database.pool.query("SELECT count(*)::int AS total FROM meeting_speakers")).rows[0].total).toBe(0);
      const { listMeetingSpeakers } = await import("@/lib/meeting-speakers");
      expect(await listMeetingSpeakers(database.pool, id, { withEmail: true })).toEqual([
        { speaker: "Pessoa 1", anonymous: true, userId: null, avatarUrl: null, email: null, origin: null, confirmed: false, voice: { source: "call", sample: "fala antiga" } },
      ]);
    } finally {
      await rm(before, { recursive: true, force: true });
      await database.drop();
    }
  });
});
