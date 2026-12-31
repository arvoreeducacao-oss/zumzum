import { describe, expect, it } from "vitest";
import { namesMatch, rankBriefMatches, sameMeetingTitle, type BriefCandidate } from "@/lib/brief";
import { attendeesOf } from "@/lib/calendar/agenda-items";

const candidate = (id: string, startedAt: string, more: Partial<BriefCandidate> = {}): BriefCandidate => ({ id, title: "Outra coisa", startedAt, ownerEmail: "lia@exemplo.com", speakers: [], ...more });

describe("brief antes da reunião", () => {
  it("casa nome falado com convidado sem confundir primeiro nome", () => {
    expect(namesMatch("Caio Tavares", "caio tavares")).toBe(true);
    expect(namesMatch("Caio Tavares", "Caio Augusto Tavares")).toBe(true);
    expect(namesMatch("Débora Prado", "Debora Prado")).toBe(true);
    expect(namesMatch("Caio", "Caio Tavares")).toBe(false);
    expect(namesMatch("Caio Lima", "Caio Tavares")).toBe(false);
    expect(namesMatch("Você", "Você")).toBe(false);
  });

  it("título genérico não conta como a mesma reunião", () => {
    expect(sameMeetingTitle("1:1 Lia / Caio", "1:1 lia - caio")).toBe(true);
    expect(sameMeetingTitle("Nova gravação", "Nova gravação")).toBe(false);
  });

  it("convidados vêm sem a própria pessoa nem salas", () => {
    expect(
      attendeesOf({
        attendees: [
          { self: true, email: "lia@exemplo.com" },
          { email: "caio.tavares@exemplo.com" },
          { email: "Dani@Parceira.com.br", displayName: "Dani Prado" },
          { email: "sala-3@resource.calendar.google.com", resource: true },
          { email: "sem-arroba" },
        ],
      }),
    ).toEqual([
      { name: "Caio Tavares", email: "caio.tavares@exemplo.com" },
      { name: "Dani Prado", email: "dani@parceira.com.br" },
    ]);
  });

  it("acha a reunião anterior mais recente por fala, dono ou título, e ignora a que começou depois", () => {
    const item = { title: "Planejamento", startsAt: "2026-10-21T15:00:00.000Z", attendees: [{ name: "Caio Tavares", email: "caio@exemplo.com" }] };
    const matches = rankBriefMatches(item, [
      candidate("depois", "2026-10-21T16:00:00.000Z", { speakers: ["Caio Tavares"] }),
      candidate("nada", "2026-10-20T10:00:00.000Z"),
      candidate("fala", "2026-10-19T10:00:00.000Z", { speakers: ["Caio Tavares"] }),
      candidate("dono", "2026-10-18T10:00:00.000Z", { ownerEmail: "Caio@exemplo.com" }),
      candidate("titulo", "2026-10-17T10:00:00.000Z", { title: "planejamento" }),
    ]);
    expect(matches.map((match) => match.candidate.id)).toEqual(["fala", "dono", "titulo"]);
    expect(matches[0]).toMatchObject({ speakerPeople: ["Caio Tavares"], ownerPeople: [], sameTitle: false });
  });
});
