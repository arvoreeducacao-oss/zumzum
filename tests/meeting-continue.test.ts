import { describe, expect, it } from "vitest";
import { canContinueMeeting, continueRefusal, sameRecordingDay, type ContinueCandidate } from "@/lib/meeting-continue";

const OWNER = "8d0f1c1e-1111-4a4a-9b9b-000000000001";
const morning = new Date("2026-12-21T12:00:00.000Z");

function candidate(change: Partial<ContinueCandidate> = {}): ContinueCandidate {
  return { ownerId: OWNER, state: "ready", source: "app", startedAt: morning, trashed: false, merged: false, sealed: true, ...change };
}

describe("continuing a meeting", () => {
  it("counts the day from the meeting start in the America/Sao_Paulo time zone", () => {
    expect(sameRecordingDay(new Date("2026-12-21T02:30:00.000Z"), new Date("2026-12-21T12:00:00.000Z"))).toBe(false);
    expect(sameRecordingDay(new Date("2026-12-21T12:00:00.000Z"), new Date("2026-12-22T02:30:00.000Z"))).toBe(true);
    expect(sameRecordingDay(new Date("2026-12-21T12:00:00.000Z"), new Date("2026-12-22T03:00:00.000Z"))).toBe(false);
  });

  it("accepts the owner's ready meeting from the same day, sealed or open when sealing is off", () => {
    const afternoon = new Date("2026-12-21T19:00:00.000Z");
    expect(continueRefusal(candidate(), OWNER, afternoon, true)).toBeNull();
    expect(continueRefusal(candidate({ state: "summary-failed" }), OWNER, afternoon, true)).toBeNull();
    expect(continueRefusal(candidate({ sealed: false }), OWNER, afternoon, false)).toBeNull();
    expect(canContinueMeeting(candidate(), OWNER, afternoon, true)).toBe(true);
  });

  it("refuses with the right reason", () => {
    const afternoon = new Date("2026-12-21T19:00:00.000Z");
    const codeOf = (found: ContinueCandidate | null, sealedOnly = true, viewer = OWNER, now = afternoon) => continueRefusal(found, viewer, now, sealedOnly)?.code;
    expect(codeOf(null)).toBe("continue-not-found");
    expect(codeOf(candidate(), true, "8d0f1c1e-1111-4a4a-9b9b-000000000002")).toBe("continue-not-owner");
    expect(codeOf(candidate({ merged: true, trashed: true }))).toBe("continue-merged");
    expect(codeOf(candidate({ trashed: true }))).toBe("continue-trashed");
    expect(codeOf(candidate({ source: "captions" }))).toBe("continue-not-app");
    expect(codeOf(candidate({ state: "recording" }))).toBe("continue-recording");
    expect(codeOf(candidate({ state: "summarizing" }))).toBe("continue-not-ready");
    expect(codeOf(candidate({ state: "summarizing", sealed: false }), false)).toBeUndefined();
    expect(codeOf(candidate(), true, OWNER, new Date("2026-12-22T11:00:00.000Z"))).toBe("continue-other-day");
    expect(codeOf(candidate({ sealed: false }))).toBe("continue-not-sealed");
    expect(canContinueMeeting(candidate({ state: "summarizing" }), OWNER, afternoon, true)).toBe(false);
  });
});
