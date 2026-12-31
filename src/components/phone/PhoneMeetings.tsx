"use client";

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { groupRows, ON_THIS_PHONE, ON_THIS_PHONE_LABEL, opensOnlyWithKey, type PhoneRow } from "@/lib/phone-row";
import { useBrowserKeys } from "../BrowserKeys";
import { type MeetingGroup, MeetingGroups } from "./MeetingGroups";
import { KeptRecording } from "./recording/KeptRecording";
import { usePhoneRecorder } from "./recording/PhoneRecorder";
import { useFreshOnReturn } from "./use-back";
import { useMeetingsOnThisPhone } from "./use-queued-parts";

const FIRST_ROWS = 40;
const MORE_ROWS = 40;
const NONE: ReadonlySet<string> = new Set();

type PhoneMeetingsProps = { rows: PhoneRow[]; viewer: { name: string; email: string }; place: "home" | "list" | "trash"; empty: ReactNode };

export function PhoneMeetings({ rows, viewer, place, empty }: PhoneMeetingsProps) {
  useFreshOnReturn();
  const { state } = useBrowserKeys();
  const { offline, waiting } = usePhoneRecorder();
  const onThisPhone = useMeetingsOnThisPhone();
  const [limit, setLimit] = useState(FIRST_ROWS);
  const endRef = useRef<HTMLDivElement>(null);
  const onHome = place === "home";

  const listed = useMemo(
    () =>
      rows
        .filter((row) => !(state.kind === "unlinked" && opensOnlyWithKey(row)) && !(onHome && waiting.some((recording) => recording.meetingId === row.id)))
        .map((row): PhoneRow => {
          if (!onThisPhone.has(row.id)) return row;
          return { ...row, status: offline ? { kind: "sending", tone: "warn", text: "Vai quando a internet voltar" } : { kind: "sending", tone: "info", text: "Enviando" } };
        }),
    [rows, onHome, state.kind, onThisPhone, offline, waiting],
  );
  const hasMore = listed.length > limit;
  const groups = useMemo((): MeetingGroup[] => {
    const byDay = groupRows(listed.slice(0, limit), onHome ? onThisPhone : NONE);
    if (!onHome || waiting.length === 0) return byDay;
    const lead = waiting.map((recording) => <KeptRecording key={recording.id} recording={recording} row={rows.find((row) => row.id === recording.meetingId) ?? null} />);
    const [first, ...others] = byDay;
    if (first?.key === ON_THIS_PHONE) return [{ ...first, lead }, ...others];
    return [{ key: ON_THIS_PHONE, label: ON_THIS_PHONE_LABEL, rows: [], lead }, ...byDay];
  }, [listed, limit, onHome, onThisPhone, waiting, rows]);

  useEffect(() => {
    const end = endRef.current;
    if (!hasMore || !end) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setLimit((current) => current + MORE_ROWS);
    }, { rootMargin: "800px" });
    observer.observe(end);
    return () => observer.disconnect();
  }, [hasMore, limit]);

  return (
    <>
      <MeetingGroups groups={groups} viewer={viewer} empty={rows.length > listed.length ? null : empty} inTrash={place === "trash"} />
      {hasMore ? <div ref={endRef} aria-hidden="true" /> : null}
    </>
  );
}
