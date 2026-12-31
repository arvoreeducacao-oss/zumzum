"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { dueReminders, reminderKey, type UpcomingMeeting } from "@/lib/agenda-reminder";
import { clockTime } from "@/lib/format";

const REFRESH_MILLISECONDS = 10 * 60_000;
const CHECK_MILLISECONDS = 15_000;
const SHOWN_STORAGE_KEY = "aveia-lembretes-mostrados";

function readShown(): Set<string> {
  try {
    const raw = sessionStorage.getItem(SHOWN_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

function writeShown(shown: Set<string>): void {
  try {
    sessionStorage.setItem(SHOWN_STORAGE_KEY, JSON.stringify([...shown].slice(-50)));
  } catch {}
}

export function useMeetingReminder(): { current: UpcomingMeeting | null; dismiss: () => void } {
  const [current, setCurrent] = useState<UpcomingMeeting | null>(null);
  const meetingsRef = useRef<UpcomingMeeting[]>([]);

  const remind = useCallback((meeting: UpcomingMeeting) => {
    setCurrent(meeting);
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const notice = new Notification(`Já vai começar: ${meeting.title}`, {
      body: `Às ${clockTime(meeting.startsAt)}. Clique para gravar no ZumZum.`,
      tag: `aveia-agenda-${reminderKey(meeting)}`,
    });
    notice.onclick = () => {
      window.focus();
      notice.close();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch("/api/calendar/upcoming", { credentials: "same-origin" });
        if (!response.ok) return;
        const payload = (await response.json()) as { items?: UpcomingMeeting[] };
        if (!cancelled) meetingsRef.current = Array.isArray(payload.items) ? payload.items : [];
      } catch {}
    };
    const check = () => {
      if (cancelled) return;
      const shown = readShown();
      const due = dueReminders(meetingsRef.current, Date.now(), shown);
      const next = due[due.length - 1];
      if (!next) return;
      for (const meeting of due) shown.add(reminderKey(meeting));
      writeShown(shown);
      remind(next);
    };
    void load().then(check);
    const refresh = setInterval(() => void load(), REFRESH_MILLISECONDS);
    const tick = setInterval(check, CHECK_MILLISECONDS);
    return () => {
      cancelled = true;
      clearInterval(refresh);
      clearInterval(tick);
    };
  }, [remind]);

  const dismiss = useCallback(() => setCurrent(null), []);
  return { current, dismiss };
}
