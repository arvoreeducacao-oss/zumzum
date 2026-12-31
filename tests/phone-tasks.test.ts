import { describe, expect, it } from "vitest";
import { latestFirst, sealedTaskGroup, type SealedTaskSource } from "@/lib/phone-tasks";
import type { SealedPreview } from "@/lib/sealed-open";

const source: SealedTaskSource = { meetingId: "m1", title: "Reunião das 10:30", startedAt: "2027-01-12T13:30:00.000Z", day: "Hoje", owned: true, doneTaskIds: ["t2"] };

function preview(change: Partial<SealedPreview> = {}): SealedPreview {
  return {
    title: "Plano das visitas",
    participants: [],
    summary: null,
    tasks: [
      { id: "t1", text: "Confirmar as datas", owner: null, mine: true, done: false },
      { id: "t2", text: "Separar os kits", owner: "Lia", mine: false, done: false },
      { id: "t3", text: "Fechar a lista", owner: "Caio Tavares", mine: false, done: false },
    ],
    ...change,
  };
}

describe("the tasks of sealed meetings on the phone", () => {
  it("brings only the person's own and respects what they already marked", () => {
    expect(sealedTaskGroup(source, preview(), "Lia Moreira")).toEqual({
      meetingId: "m1",
      title: "Plano das visitas",
      startedAt: source.startedAt,
      day: "Hoje",
      tasks: [
        { id: "t1", text: "Confirmar as datas", kind: null, done: false },
        { id: "t2", text: "Separar os kits", kind: null, done: true },
      ],
    });
  });

  it("in someone else's meeting, what belongs to who recorded is not mine", () => {
    const group = sealedTaskGroup({ ...source, owned: false }, preview(), "Lia Moreira");
    expect(group?.tasks.map((task) => task.id)).toEqual(["t2"]);
  });

  it("goes away without a task of the person and uses the time when the title does not open", () => {
    expect(sealedTaskGroup(source, preview({ tasks: [] }), "Lia Moreira")).toBeNull();
    expect(sealedTaskGroup(source, preview({ title: null }), "Lia Moreira")?.title).toBe("Reunião das 10:30");
  });

  it("puts the newest meeting first", () => {
    const older = { meetingId: "a", title: "", startedAt: "2027-01-10T10:00:00.000Z", day: "", tasks: [] };
    const newer = { ...older, meetingId: "b", startedAt: "2027-01-12T10:00:00.000Z" };
    expect(latestFirst([older, newer]).map((group) => group.meetingId)).toEqual(["b", "a"]);
  });
});
