import { captureRoomOf } from "./capture";
import type { Db } from "./db";

export async function ownRecordingInstead(db: Db, meetingId: string, viewerId: string): Promise<string | null> {
  const found = await db.query<{ id: string; linked: boolean }>(
    `SELECT mine.id, (mine.capture_of IS NOT DISTINCT FROM other.id OR other.capture_of IS NOT DISTINCT FROM mine.id) AS linked
       FROM meetings other
       JOIN meetings mine ON mine.owner_id = $2 AND mine.id <> other.id AND mine.source = 'app' AND mine.deleted_at IS NULL
      WHERE other.id = $1 AND other.owner_id <> $2
        AND EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = other.id)
        AND EXISTS (SELECT 1 FROM meeting_key_wraps w WHERE w.meeting_id = mine.id AND w.user_id = $2 AND w.kind = 'summary')
        AND NOT EXISTS (SELECT 1 FROM meeting_key_wraps w WHERE w.meeting_id = other.id AND w.user_id = $2 AND w.kind = 'summary')
        AND NOT EXISTS (
          SELECT 1 FROM meeting_team_wraps t
            JOIN team_key_wraps w ON w.folder_id = t.folder_id AND w.team_key_version = t.team_key_version AND w.user_id = $2
           WHERE t.meeting_id = other.id AND t.kind = 'summary' AND other.visibility = 'folder' AND other.folder_id = t.folder_id
        )
        AND NOT EXISTS (SELECT 1 FROM meeting_link_wraps l WHERE l.meeting_id = other.id AND other.visibility = 'link')
        AND mine.started_at < COALESCE(other.ended_at, now()) AND COALESCE(mine.ended_at, now()) > other.started_at
      ORDER BY linked DESC, mine.started_at`,
    [meetingId, viewerId],
  );
  if (found.rows.length === 0) return null;
  if (found.rows[0]!.linked) return found.rows[0]!.id;
  const room = await captureRoomOf(db, meetingId);
  if (!room) return null;
  for (const row of found.rows) if ((await captureRoomOf(db, row.id)) === room) return row.id;
  return null;
}
