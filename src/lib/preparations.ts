import type { Pool } from "pg";
import { LIMITS } from "./config";
import { meetingCipher, userCipher, userCipherForWrite, type ContentCipher } from "./content";
import { withTransaction, type Db } from "./db";
import { forbidden } from "./errors";
import { isUuid } from "./http";
import { isActiveFolderMember } from "./meetings";
import { isSealedMeeting } from "./sealed-guard";

export const MAX_PREPARED_FOLDERS = 50;

const EVENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,1024}$/;

export type Preparation = {
  eventId: string;
  title: string;
  startsAt: string | null;
  onEndChosen: boolean;
  onEndFolderId: string | null;
  personalFolderIds: string[];
  myNotes: string;
  meetingId: string | null;
};

export type PreparationInput = {
  title: string;
  startsAt: string | null;
  onEndChosen: boolean;
  onEndFolderId: string | null;
  personalFolderIds: string[];
  myNotes: string;
};

type PreparationRow = {
  event_id: string;
  title: string;
  starts_at: Date | null;
  on_end_chosen: boolean;
  on_end_folder_id: string | null;
  personal_folder_ids: string[];
  my_notes: string;
  meeting_id: string | null;
};

export function isCalendarEventId(value: unknown): value is string {
  return typeof value === "string" && EVENT_ID_PATTERN.test(value);
}

function preparationOf(row: PreparationRow, cipher: ContentCipher): Preparation {
  return {
    eventId: row.event_id,
    title: cipher.open(row.title),
    startsAt: row.starts_at ? row.starts_at.toISOString() : null,
    onEndChosen: row.on_end_chosen,
    onEndFolderId: row.on_end_folder_id,
    personalFolderIds: row.personal_folder_ids,
    myNotes: cipher.open(row.my_notes),
    meetingId: row.meeting_id,
  };
}

export async function loadPreparation(db: Db, userId: string, eventId: string): Promise<Preparation | null> {
  const result = await db.query<PreparationRow>(
    `SELECT event_id, title, starts_at, on_end_chosen, on_end_folder_id, personal_folder_ids, my_notes, meeting_id
     FROM meeting_preparations WHERE user_id = $1 AND event_id = $2`,
    [userId, eventId],
  );
  const row = result.rows[0];
  return row ? preparationOf(row, await userCipher(db, userId)) : null;
}

export function cleanPreparationInput(body: Record<string, unknown>): PreparationInput {
  const startsAt = typeof body.startsAt === "string" && !Number.isNaN(Date.parse(body.startsAt)) ? new Date(body.startsAt).toISOString() : null;
  const folderIds = Array.isArray(body.personalFolderIds) ? body.personalFolderIds.filter((value): value is string => isUuid(value)) : [];
  return {
    title: typeof body.title === "string" ? body.title.trim().slice(0, LIMITS.titleChars) : "",
    startsAt,
    onEndChosen: body.onEndChosen === true,
    onEndFolderId: body.onEndChosen === true && isUuid(body.onEndFolderId) ? body.onEndFolderId : null,
    personalFolderIds: [...new Set(folderIds)].slice(0, MAX_PREPARED_FOLDERS),
    myNotes: typeof body.myNotes === "string" ? body.myNotes.slice(0, LIMITS.myNotesChars) : "",
  };
}

export async function savePreparation(db: Db, userId: string, eventId: string, input: PreparationInput): Promise<"saved" | "recorded"> {
  if (input.onEndFolderId && !(await isActiveFolderMember(db, input.onEndFolderId, userId))) throw forbidden("Você não está nesse time.");
  const owned = await db.query<{ id: string }>("SELECT id FROM personal_folders WHERE owner_id = $1 AND id = ANY($2::uuid[])", [userId, input.personalFolderIds]);
  const ownedIds = new Set(owned.rows.map((row) => row.id));
  const cipher = await userCipherForWrite(db, userId);
  const result = await db.query<{ meeting_id: string | null }>(
    `INSERT INTO meeting_preparations (user_id, event_id, title, starts_at, on_end_chosen, on_end_folder_id, personal_folder_ids, my_notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[], $8)
     ON CONFLICT (user_id, event_id) DO UPDATE SET
       title = EXCLUDED.title,
       starts_at = EXCLUDED.starts_at,
       on_end_chosen = EXCLUDED.on_end_chosen,
       on_end_folder_id = EXCLUDED.on_end_folder_id,
       personal_folder_ids = EXCLUDED.personal_folder_ids,
       my_notes = EXCLUDED.my_notes,
       updated_at = now()
     WHERE meeting_preparations.meeting_id IS NULL
     RETURNING meeting_id`,
    [userId, eventId, cipher.seal(input.title), input.startsAt, input.onEndChosen, input.onEndFolderId, input.personalFolderIds.filter((id) => ownedIds.has(id)), cipher.seal(input.myNotes)],
  );
  return result.rows.length > 0 ? "saved" : "recorded";
}

export async function attachPreparation(pool: Pool, userId: string, eventId: string, meetingId: string): Promise<boolean> {
  return withTransaction(pool, async (db) => {
    const found = await db.query<PreparationRow>(
      `SELECT event_id, title, starts_at, on_end_chosen, on_end_folder_id, personal_folder_ids, my_notes, meeting_id
       FROM meeting_preparations WHERE user_id = $1 AND event_id = $2 AND meeting_id IS NULL
       FOR UPDATE`,
      [userId, eventId],
    );
    const row = found.rows[0];
    if (!row) return false;
    await db.query("UPDATE meeting_preparations SET meeting_id = $3, updated_at = now() WHERE user_id = $1 AND event_id = $2", [userId, eventId, meetingId]);
    const myNotes = (await userCipher(db, userId)).open(row.my_notes);
    if (myNotes.trim() && !(await isSealedMeeting(db, meetingId))) {
      const cipher = await meetingCipher(db, meetingId);
      await db.query("UPDATE notes SET my_notes = $2, updated_at = now() WHERE meeting_id = $1 AND my_notes = ''", [meetingId, cipher.seal(myNotes)]);
    }
    await db.query(
      `INSERT INTO personal_folder_meetings (folder_id, meeting_id)
       SELECT pf.id, $2 FROM personal_folders pf WHERE pf.owner_id = $1 AND pf.id = ANY($3::uuid[])
       ON CONFLICT (folder_id, meeting_id) DO NOTHING`,
      [userId, meetingId, row.personal_folder_ids],
    );
    if (row.on_end_chosen) {
      const keepsTeam = row.on_end_folder_id !== null && (await isActiveFolderMember(db, row.on_end_folder_id, userId));
      await db.query("UPDATE meetings SET on_end_folder_id = $2, updated_at = now() WHERE id = $1", [meetingId, keepsTeam ? row.on_end_folder_id : null]);
    }
    return true;
  });
}
