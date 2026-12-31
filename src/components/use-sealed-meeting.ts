"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { BrowserUnlinked, openOne } from "@/lib/browser-session";
import type { OpenedMeeting } from "@/lib/sealed-open";
import { WAITING_CHECK_MS } from "@/lib/sealed-view";
import { useBrowserKeys } from "./BrowserKeys";
import type { ClientLine } from "./meeting-types";

export type Opening = { kind: "opening" } | { kind: "open"; meeting: OpenedMeeting } | { kind: "key-waiting" } | { kind: "team-waiting" } | { kind: "locked" } | { kind: "failed" };

export function linesOf(meeting: OpenedMeeting, startedAt: string): ClientLine[] {
  const start = Date.parse(startedAt);
  return (meeting.lines ?? []).map((line, index) => ({
    key: `${index}`,
    at: new Date(start + line.startMs).toISOString(),
    source: "",
    speaker: meeting.speakers[String(line.speaker)] ?? `Pessoa ${line.speaker + 1}`,
    text: line.text,
    updatedAt: "",
  }));
}

export function hasSummary(meeting: OpenedMeeting): boolean {
  return Boolean(meeting.summary?.summary) || (meeting.summary?.sections ?? []).some((section) => section.items.length > 0) || meeting.tasks.length > 0;
}

type SealedMeetingInput = { meetingId: string; teamId: string | null; writing: boolean; onOpened?: (title: string | null) => void };

export function useSealedMeeting({ meetingId, teamId, writing, onOpened }: SealedMeetingInput) {
  const router = useRouter();
  const { state, dropped } = useBrowserKeys();
  const keys = state.kind === "linked" ? state.keys : null;
  const [opening, setOpening] = useState<Opening>({ kind: "opening" });
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const round = useRef(0);
  const busy = useRef(false);

  const check = useCallback(async () => {
    if (!keys || busy.current) return;
    const mine = round.current;
    busy.current = true;
    setChecking(true);
    try {
      const outcome = await openOne(keys, meetingId, teamId);
      if (mine !== round.current) return;
      setOpening(outcome.state === "open" ? { kind: "open", meeting: outcome.meeting } : { kind: outcome.state });
      if (outcome.state === "open") onOpened?.(outcome.meeting.title?.trim() || null);
    } catch (error) {
      if (mine !== round.current) return;
      if (error instanceof BrowserUnlinked) dropped();
      else setOpening((before) => (before.kind === "opening" ? { kind: "failed" } : before));
    } finally {
      if (mine === round.current) {
        busy.current = false;
        setChecking(false);
        setCheckedAt(new Date().toISOString());
      }
    }
  }, [keys, meetingId, teamId, onOpened, dropped]);

  useEffect(() => {
    const first = setTimeout(() => void check(), 0);
    return () => {
      clearTimeout(first);
      round.current += 1;
      busy.current = false;
    };
  }, [check]);

  const waiting = opening.kind === "key-waiting" || opening.kind === "team-waiting";
  const stillWriting = writing && opening.kind === "open" && !hasSummary(opening.meeting);
  const watching = waiting || stillWriting;
  useEffect(() => {
    if (!watching) return;
    const again = () => {
      if (document.visibilityState !== "visible") return;
      if (stillWriting) router.refresh();
      void check();
    };
    const timer = setInterval(again, WAITING_CHECK_MS);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
    };
  }, [watching, stillWriting, check, router]);

  return { opening, checkedAt, checking, check, stillWriting };
}
