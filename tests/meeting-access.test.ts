import { describe, expect, it } from "vitest";
import { meetingAccess } from "@/lib/meeting-access";
import { faceOf, toneOf, visiblePeople } from "@/lib/faces";
import { agendaParticipants, type MeetingParticipant } from "@/lib/meeting-participants";

const person = (name: string): MeetingParticipant => ({ name, initials: name.slice(0, 2).toUpperCase(), photoUrl: null, isViewer: false });

describe("meetingAccess", () => {
  it("says who sees a private note and a note open by link", () => {
    expect(meetingAccess("private", null)).toMatchObject({ kind: "private", label: "Só você", detail: "Ninguém mais vê esta nota" });
    expect(meetingAccess("link", null)).toMatchObject({ kind: "link", label: "Quem tem o link", detail: "Abre com o login da organização" });
  });

  it("names the team and counts its people, or the whole organization for a public team", () => {
    const people = [person("Lia Moreira"), person("Caio Tavares")];
    expect(meetingAccess("folder", "Produto", { isPublic: false, memberCount: 12, people })).toMatchObject({
      kind: "team",
      label: "Time Produto",
      detail: "12 pessoas veem esta nota",
      people,
      peopleTotal: 12,
    });
    expect(meetingAccess("folder", "Produto", { isPublic: false, memberCount: 1, people }).detail).toBe("1 pessoa vê esta nota");
    expect(meetingAccess("folder", "Produto", { isPublic: true, memberCount: 3, people }).detail).toBe("Toda a organização vê esta nota");
  });
});

describe("visiblePeople", () => {
  it("shows up to four people, and three plus a count above that", () => {
    const four = ["Ana", "Bia", "Caio", "Davi"].map(person);
    expect(visiblePeople(four)).toEqual({ shown: four, rest: 0 });
    const six = [...four, person("Edu"), person("Fê")];
    expect(visiblePeople(six)).toEqual({ shown: six.slice(0, 3), rest: 3 });
    expect(visiblePeople(four.slice(0, 2), 9)).toEqual({ shown: four.slice(0, 2), rest: 7 });
  });

  it("gives the same tone to the same name", () => {
    expect(toneOf("Caio Tavares")).toBe(toneOf("Caio Tavares"));
    expect(["c1", "c2", "c3", "c4"]).toContain(toneOf("Bruna Reis"));
  });
});

describe("faceOf", () => {
  it("sends initials, photo and tone, with the viewer in green and never a name", () => {
    const viewer = { ...person("Lia Moreira"), initials: "LM", isViewer: true, photoUrl: "https://foto.exemplo/lia" };
    const face = faceOf([viewer, person("Caio Tavares"), person("Bruna Reis"), person("Rafa Freitas"), person("Duda Souza")]);
    expect(face.rest).toBe(2);
    expect(face.people).toEqual([
      { initials: "LM", photoUrl: "https://foto.exemplo/lia", tone: "me" },
      { initials: "CA", photoUrl: null, tone: toneOf("Caio Tavares") },
      { initials: "BR", photoUrl: null, tone: toneOf("Bruna Reis") },
    ]);
    expect(JSON.stringify(face)).not.toContain("Caio");
  });
});

describe("agendaParticipants", () => {
  it("puts the viewer first and finds the photos by e-mail", () => {
    const photos = new Map([
      ["lia.moreira@exemplo.com", "https://foto.exemplo/lia-diretorio"],
      ["caio.tavares@exemplo.com", "https://foto.exemplo/caio"],
    ]);
    const viewer = { name: "Lia Moreira", email: "Lia.Moreira@exemplo.com", avatarUrl: null };
    const people = agendaParticipants([{ name: "Caio Tavares", email: "caio.tavares@exemplo.com" }, { name: "Marina Fonseca", email: "marina@fora.com" }], viewer, photos);
    expect(people.map((participant) => [participant.initials, participant.photoUrl, participant.isViewer])).toEqual([
      ["LM", "https://foto.exemplo/lia-diretorio", true],
      ["CT", "https://foto.exemplo/caio", false],
      ["MF", null, false],
    ]);
    expect(agendaParticipants([], { ...viewer, avatarUrl: "https://foto.exemplo/login" }, photos)[0]?.photoUrl).toBe("https://foto.exemplo/login");
  });
});
