import type { Db } from "./db";
import { sameMeetingTitle } from "./brief";
import { ciphersOfMeetings, readerOf } from "./content";
import { isActiveFolderMember } from "./meetings";

const RECURRING_LOOKBACK_DAYS = 60;
const RECURRING_CANDIDATES = 50;

export async function recurringTeamFor(db: Db, ownerId: string, title: string): Promise<string | null> {
  if (!title.trim()) return null;
  const result = await db.query<{ id: string; title: string; folder_id: string; content_key: string | null }>(
    `SELECT id, title, folder_id, content_key FROM meetings
     WHERE owner_id = $1 AND deleted_at IS NULL AND state <> 'recording'
       AND visibility = 'folder' AND folder_id IS NOT NULL
       AND started_at > now() - make_interval(days => $2)
     ORDER BY started_at DESC
     LIMIT $3`,
    [ownerId, RECURRING_LOOKBACK_DAYS, RECURRING_CANDIDATES],
  );
  const ciphers = await ciphersOfMeetings(result.rows);
  const previous = result.rows.find((row) => sameMeetingTitle(readerOf(ciphers, row.id).open(row.title), title));
  if (!previous) return null;
  return (await isActiveFolderMember(db, previous.folder_id, ownerId)) ? previous.folder_id : null;
}
