export type UpcomingMeeting = { id: string; title: string; startsAt: string; endsAt: string; joinUrl: string; joinKind: "meet" | "zoom" | "teams" };

export const REMIND_BEFORE_MILLISECONDS = 60_000;
export const REMIND_LATE_MILLISECONDS = 5 * 60_000;

export function reminderKey(meeting: Pick<UpcomingMeeting, "id" | "startsAt">): string {
  return `${meeting.id}@${meeting.startsAt}`;
}

export function dueReminders(meetings: UpcomingMeeting[], now: number, shown: ReadonlySet<string>): UpcomingMeeting[] {
  return meetings.filter((meeting) => {
    const start = Date.parse(meeting.startsAt);
    if (!Number.isFinite(start) || shown.has(reminderKey(meeting))) return false;
    return start - now <= REMIND_BEFORE_MILLISECONDS && now - start <= REMIND_LATE_MILLISECONDS;
  });
}
