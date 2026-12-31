import type { Db } from "./db";
import { listMeetingMatchesForViewer } from "./meetings";
import type { RecordedEvent } from "./phone-agenda";
import { phoneRowsOf, type PhoneRowViewer } from "./phone-rows";

export async function recordedEventsOf(db: Db, viewer: PhoneRowViewer, eventIds: string[], now: Date): Promise<Map<string, RecordedEvent>> {
  const recorded = new Map<string, RecordedEvent>();
  if (eventIds.length === 0) return recorded;
  const linked = await db.query<{ event_id: string; meeting_id: string }>("SELECT event_id, meeting_id FROM meeting_preparations WHERE user_id = $1 AND meeting_id IS NOT NULL AND event_id = ANY($2::text[])", [viewer.id, eventIds]);
  if (linked.rows.length === 0) return recorded;
  const meetingIds = new Set(linked.rows.map((row) => row.meeting_id));
  const listed = await listMeetingMatchesForViewer(db, viewer, { kind: "mine" });
  const rows = await phoneRowsOf(db, { items: listed.items.filter((item) => meetingIds.has(item.id)), tasks: listed.tasks }, viewer, now);
  const statuses = new Map(rows.map((row) => [row.id, row.status]));
  for (const row of linked.rows) {
    if (statuses.has(row.meeting_id)) recorded.set(row.event_id, { meetingId: row.meeting_id, status: statuses.get(row.meeting_id) ?? null });
  }
  return recorded;
}
