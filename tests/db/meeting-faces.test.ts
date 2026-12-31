import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { saveDirectoryPeople } from "@/lib/directory";
import { addFolderMemberByEmail, createFolder, removeFolderMember, teamAccessOf } from "@/lib/folders";
import { noteParticipants, participantsOf, type ParticipantSource } from "@/lib/meeting-participants";
import { createMeeting, listMeetingsForViewer, setMeetingSharing, upsertCaptionLines } from "@/lib/meetings";
import { setAvatar } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type Person = { id: string; email: string; name: string };

const BRUNA_PHOTO = "https://lh3.googleusercontent.com/a/bruna";
const LIA_PHOTO = "https://lh3.googleusercontent.com/a/lia";

describe.skipIf(!hasTestDatabase)("faces on the meeting list", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let admin: Person;
  const previousEnv = { ...process.env };

  const viewerOf = (person: Person) => ({ id: person.id, email: person.email });

  const sourceOf = (id: string, owner: Person, speakers: string[]): ParticipantSource => ({
    id,
    speakers,
    ownerId: owner.id,
    ownerName: owner.name,
    ownerEmail: owner.email,
    ownerAvatarUrl: owner.id === lia.id ? LIA_PHOTO : null,
  });

  const facesOf = async (id: string, owner: Person, speakers: string[], viewer: Person) =>
    (await participantsOf(database.pool, [sourceOf(id, owner, speakers)], viewerOf(viewer))).get(id);

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "admin@exemplo.com";
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    admin = await insertUser(database.pool, "admin@exemplo.com", "Admin");
    await setAvatar(database.pool, lia.id, LIA_PHOTO);
    await saveDirectoryPeople(database.pool, [{ email: "bruna.reis@exemplo.com", name: "Bruna Reis", photoUrl: BRUNA_PHOTO }], new Date());
  });

  afterAll(async () => {
    process.env = previousEnv;
    await database.drop();
  });

  it("shows who spoke, with the directory photo and the viewer marked", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Planejamento", source: "captions" });
    await database.pool.query(
      "INSERT INTO meeting_speakers (meeting_id, speaker, email, user_id, origin) VALUES ($1, 'Bruna Reis', 'bruna.reis@exemplo.com', NULL, 'meet'), ($1, 'Caio Tavares', NULL, $2, 'meet')",
      [meeting, caio.id],
    );
    const faces = await facesOf(meeting, lia, ["Bruna Reis", "Caio Tavares", "Pessoa 2", "Chamada"], caio);
    expect(faces).toEqual([
      { name: "Bruna Reis", initials: "BR", photoUrl: BRUNA_PHOTO, isViewer: false },
      { name: "Caio Tavares", initials: "CT", photoUrl: null, isViewer: true },
    ]);
  });

  it("turns the recorder's own label into the owner, once", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "1:1", source: "captions" });
    const faces = await facesOf(meeting, lia, ["Você", "Caio Tavares", "Lia Moreira"], lia);
    expect(faces).toEqual([
      { name: "Lia Moreira", initials: "LM", photoUrl: LIA_PHOTO, isViewer: true },
      { name: "Caio Tavares", initials: "CT", photoUrl: null, isViewer: false },
    ]);
  });

  it("falls back to the owner when nobody is named", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Ditado", source: "captions" });
    expect(await facesOf(meeting, lia, ["Pessoa 1", "Som da aba"], caio)).toEqual([{ name: "Lia Moreira", initials: "LM", photoUrl: LIA_PHOTO, isViewer: false }]);
  });

  it("comes with every meeting on the list", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Retro", source: "captions" });
    await upsertCaptionLines(database.pool, meeting, [{ key: "a", speaker: "Bruna Reis", text: "oi", seenAt: Date.now() }]);
    const items = await listMeetingsForViewer(database.pool, viewerOf(lia), { kind: "all" });
    expect(items.find((item) => item.id === meeting)?.participants.map((person) => person.name)).toEqual(["Bruna Reis"]);
  });

  it("keeps who spoke to the people who can read the transcript", async () => {
    const team = await createFolder(database.pool, admin.id, "Leitura", { joinCreator: false });
    await addFolderMemberByEmail(database.pool, team, { id: admin.id, email: admin.email }, caio.email);
    await addFolderMemberByEmail(database.pool, team, { id: admin.id, email: admin.email }, lia.email);
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Só as notas", source: "captions" });
    await upsertCaptionLines(database.pool, meeting, [{ key: "a", speaker: "Bruna Reis", text: "oi", seenAt: Date.now() }]);
    await setMeetingSharing(database.pool, meeting, { visibility: "folder", folderId: team, shareTranscript: false });
    const namesFor = async (person: Person) =>
      (await listMeetingsForViewer(database.pool, viewerOf(person), { kind: "all" })).find((item) => item.id === meeting)?.participants.map((face) => face.name);
    expect(await namesFor(lia)).toEqual(["Bruna Reis"]);
    expect(await namesFor(caio)).toEqual(["Lia Moreira"]);
    await setMeetingSharing(database.pool, meeting, { visibility: "folder", folderId: team, shareTranscript: true });
    expect(await namesFor(caio)).toEqual(["Bruna Reis"]);
  });

  it("puts the recorder first on the note, even when the recorder never spoke", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Escuta", source: "captions" });
    await database.pool.query("INSERT INTO meeting_speakers (meeting_id, speaker, email, user_id, origin) VALUES ($1, 'Bruna Reis', 'bruna.reis@exemplo.com', NULL, 'meet')", [meeting]);
    const people = await noteParticipants(database.pool, sourceOf(meeting, lia, ["Bruna Reis", "Caio Tavares"]), viewerOf(lia), true);
    expect(people.map(({ name, email, recorded, spoke }) => ({ name, email, recorded, spoke }))).toEqual([
      { name: "Lia Moreira", email: "lia.moreira@exemplo.com", recorded: true, spoke: false },
      { name: "Bruna Reis", email: "bruna.reis@exemplo.com", recorded: false, spoke: true },
      { name: "Caio Tavares", email: null, recorded: false, spoke: true },
    ]);
    expect((await facesOf(meeting, lia, ["Bruna Reis", "Caio Tavares"], lia))?.map((face) => face.name)).toEqual(["Bruna Reis", "Caio Tavares"]);
  });

  it("moves the recorder to the front when the recorder spoke after others", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Roda", source: "captions" });
    const people = await noteParticipants(database.pool, sourceOf(meeting, lia, ["Caio Tavares", "Você"]), viewerOf(lia), true);
    expect(people.map(({ name, spoke }) => ({ name, spoke }))).toEqual([
      { name: "Lia Moreira", spoke: true },
      { name: "Caio Tavares", spoke: true },
    ]);
  });

  it("hides every email from someone who is not the owner", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Compartilhada", source: "captions" });
    await database.pool.query("INSERT INTO meeting_speakers (meeting_id, speaker, email, user_id, origin) VALUES ($1, 'Bruna Reis', 'bruna.reis@exemplo.com', NULL, 'meet')", [meeting]);
    const people = await noteParticipants(database.pool, sourceOf(meeting, lia, ["Bruna Reis"]), viewerOf(caio), false);
    expect(people.map(({ name, email }) => ({ name, email }))).toEqual([
      { name: "Lia Moreira", email: null },
      { name: "Bruna Reis", email: null },
    ]);
  });

  it("does not show the people of a private team to someone outside it", async () => {
    const team = await createFolder(database.pool, admin.id, "Diretoria", { joinCreator: false });
    await addFolderMemberByEmail(database.pool, team, { id: admin.id, email: admin.email }, lia.email);
    expect((await teamAccessOf(database.pool, [team], viewerOf(caio))).has(team)).toBe(false);
    expect((await teamAccessOf(database.pool, [team], viewerOf(lia))).get(team)?.memberCount).toBe(1);
    expect((await teamAccessOf(database.pool, [team], viewerOf(admin))).get(team)?.memberCount).toBe(1);
  });

  it("counts the active people of a team and puts the viewer first", async () => {
    const team = await createFolder(database.pool, admin.id, "Produto", { joinCreator: false });
    const open = await createFolder(database.pool, admin.id, "Toda a casa", { isPublic: true, joinCreator: false });
    const actor = { id: admin.id, email: admin.email };
    for (const email of ["caio.tavares@exemplo.com", "bruna.reis@exemplo.com", "rafa.lima@exemplo.com", "davi.souza@exemplo.com", "lia.moreira@exemplo.com"]) {
      await addFolderMemberByEmail(database.pool, team, actor, email);
    }
    const davi = await database.pool.query<{ id: string }>("SELECT id FROM users WHERE email = 'davi.souza@exemplo.com'");
    await removeFolderMember(database.pool, team, actor, davi.rows[0]!.id);
    const access = await teamAccessOf(database.pool, [team, null, open, team], viewerOf(lia));
    const produto = access.get(team);
    expect(produto?.memberCount).toBe(4);
    expect(produto?.isPublic).toBe(false);
    expect(produto?.people[0]).toMatchObject({ name: "Lia Moreira", isViewer: true, photoUrl: LIA_PHOTO });
    expect(produto?.people.find((person) => person.name === "Bruna Reis")?.photoUrl).toBe(BRUNA_PHOTO);
    expect(access.get(open)).toEqual({ isPublic: true, memberCount: 0, people: [] });
  });
});
