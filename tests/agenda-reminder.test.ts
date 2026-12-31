import { describe, expect, it } from "vitest";
import { dueReminders, reminderKey, type UpcomingMeeting } from "@/lib/agenda-reminder";

const at = (iso: string) => Date.parse(iso);
const meeting = (id: string, startsAt: string): UpcomingMeeting => ({ id, title: id, startsAt, endsAt: "2026-10-21T18:00:00.000Z", joinUrl: "https://meet.google.com/abc-defg-hij", joinKind: "meet" });

describe("aviso de reunião da agenda", () => {
  const list = [meeting("cedo", "2026-10-21T14:00:00.000Z"), meeting("agora", "2026-10-21T15:00:00.000Z"), meeting("depois", "2026-10-21T16:00:00.000Z")];

  it("avisa a partir de um minuto antes e até cinco minutos depois do início", () => {
    expect(dueReminders(list, at("2026-10-21T14:58:30.000Z"), new Set()).map((item) => item.id)).toEqual([]);
    expect(dueReminders(list, at("2026-10-21T14:59:00.000Z"), new Set()).map((item) => item.id)).toEqual(["agora"]);
    expect(dueReminders(list, at("2026-10-21T15:05:00.000Z"), new Set()).map((item) => item.id)).toEqual(["agora"]);
    expect(dueReminders(list, at("2026-10-21T15:05:01.000Z"), new Set()).map((item) => item.id)).toEqual([]);
  });

  it("não repete o aviso, mas avisa de novo se a reunião mudou de horário", () => {
    const shown = new Set([reminderKey(list[1]!)]);
    expect(dueReminders(list, at("2026-10-21T15:00:00.000Z"), shown)).toEqual([]);
    const moved = meeting("agora", "2026-10-21T15:30:00.000Z");
    expect(dueReminders([moved], at("2026-10-21T15:29:30.000Z"), shown).map((item) => item.id)).toEqual(["agora"]);
  });

  it("horário inválido nunca avisa", () => {
    expect(dueReminders([meeting("quebrada", "amanhã")], at("2026-10-21T15:00:00.000Z"), new Set())).toEqual([]);
  });
});
