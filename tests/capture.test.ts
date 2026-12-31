import { describe, expect, it } from "vitest";
import { answersPolls, pickCapture, SEALED_MEMBER_FRESH_SECONDS, stillInCall } from "@/lib/capture";
import { receivedLabel } from "@/components/MeetingParticipants";
import { LIMITS } from "@/lib/config";
import { withReceipts } from "@/lib/meeting-participants";
import { CAPTURE_SILENCE_SECONDS, CAPTURE_WAIT_LIMIT_SECONDS, chosenGaveUp } from "@/lib/sealed-capture";

const at = (minutesAgo: number, now: Date) => new Date(now.getTime() - minutesAgo * 60_000);

describe("uma captura por chamada", () => {
  it("escolhe a gravação mais longa, e antes dela a que tem o som da chamada", () => {
    const now = new Date("2026-11-30T15:00:00Z");
    const longest = { id: "longa", held_tab: true, seconds: 3600, started_at: at(70, now) };
    const shorter = { id: "curta", held_tab: true, seconds: 1200, started_at: at(65, now) };
    const micOnly = { id: "so-microfone", held_tab: false, seconds: 4000, started_at: at(80, now) };
    expect(pickCapture([shorter, micOnly, longest]).id).toBe("longa");
    expect(pickCapture([micOnly]).id).toBe("so-microfone");
    const twin = { id: "gemea", held_tab: true, seconds: 3600, started_at: at(75, now) };
    expect(pickCapture([longest, twin]).id).toBe("gemea");
  });

  it("só conta como ainda na chamada quem grava ou manda o áudio há pouco tempo", () => {
    const now = new Date("2026-11-30T15:00:00Z");
    const fresh = now.getTime() - (LIMITS.appAudioTimeoutSeconds - 60) * 1000;
    const stale = now.getTime() - (LIMITS.appAudioTimeoutSeconds + 60) * 1000;
    const base = { started_at: at(90, now), updated_at: new Date(fresh), last_beat_at: new Date(fresh) };
    expect(stillInCall({ ...base, state: "recording", ended_reason: null }, now)).toBe(true);
    expect(stillInCall({ ...base, state: "recording", ended_reason: null, last_beat_at: new Date(stale) }, now)).toBe(false);
    expect(stillInCall({ ...base, state: "summarizing", ended_reason: "receiving-app-audio" }, now)).toBe(true);
    expect(stillInCall({ ...base, state: "summarizing", ended_reason: "receiving-app-audio", updated_at: new Date(stale) }, now)).toBe(false);
    expect(stillInCall({ ...base, state: "summarizing", ended_reason: "waiting-capture" }, now)).toBe(false);
    expect(stillInCall({ ...base, state: "ready", ended_reason: "stopped" }, now)).toBe(false);
  });

  it("na gravação cifrada, só entra na escolha quem ainda pergunta ao servidor", () => {
    const now = new Date("2026-11-30T15:00:00Z");
    const fresh = new Date(now.getTime() - (SEALED_MEMBER_FRESH_SECONDS - 10) * 1000);
    const stale = new Date(now.getTime() - (SEALED_MEMBER_FRESH_SECONDS + 10) * 1000);
    expect(answersPolls({ sealed: true, updated_at: fresh }, now)).toBe(true);
    expect(answersPolls({ sealed: true, updated_at: stale }, now)).toBe(false);
    expect(answersPolls({ sealed: false, updated_at: stale }, now)).toBe(true);
  });

  it("quem espera a gravação escolhida desiste quando ela some, termina sem entregar ou demora demais", () => {
    const working = { state: "summarizing", ended_reason: "capturing", deleted: false, silent_seconds: 20 };
    expect(chosenGaveUp(working, 60)).toBe(false);
    expect(chosenGaveUp(null, 60)).toBe(true);
    expect(chosenGaveUp({ ...working, deleted: true }, 60)).toBe(true);
    expect(chosenGaveUp({ ...working, state: "ready" }, 60)).toBe(true);
    expect(chosenGaveUp({ ...working, ended_reason: "stopped" }, 60)).toBe(true);
    expect(chosenGaveUp({ ...working, silent_seconds: CAPTURE_SILENCE_SECONDS + 1 }, 60)).toBe(true);
    expect(chosenGaveUp(working, CAPTURE_WAIT_LIMIT_SECONDS + 1)).toBe(true);
  });
});

describe("entregas automáticas na lista de pessoas", () => {
  const person = (name: string, email: string, recorded = false) => ({ name, initials: "", photoUrl: null, isViewer: false, email, recorded, spoke: !recorded, added: false, invited: false });

  it("marca quem recebeu a transcrição e acrescenta quem não estava na lista", () => {
    const deliveredAt = new Date("2026-12-16T14:54:49Z");
    const people = withReceipts(
      [person("Lia Moreira", "lia@exemplo.com", true), person("Caio Tavares", "caio@exemplo.com")],
      [
        { email: "caio@exemplo.com", name: "Caio Tavares", deliveredAt },
        { email: "bia@exemplo.com", name: "", deliveredAt },
      ],
      "lia@exemplo.com",
    );
    expect(people.map((entry) => [entry.name, entry.receivedAt ?? null])).toEqual([
      ["Lia Moreira", null],
      ["Caio Tavares", deliveredAt.toISOString()],
      ["bia@exemplo.com", deliveredAt.toISOString()],
    ]);
    expect(receivedLabel(deliveredAt.toISOString())).toBe("recebeu a transcrição às 11:54");
  });
});
