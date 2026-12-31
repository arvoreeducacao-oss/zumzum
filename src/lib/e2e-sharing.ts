import { inCallSql } from "./call-members";
import type { Db } from "./db";
import { encodeBytes } from "./e2e-keys";

export type SharedKeyKind = "summary" | "transcript";

export type PendingRecipient = { email: string; keyVersion: number; kinds: SharedKeyKind[]; recorded: boolean };

export type OwnWrap = { kind: SharedKeyKind; keyVersion: number; wrap: string };

export type PendingTeam = { folderId: string; teamKeyVersion: number; kinds: SharedKeyKind[] };

export type PendingMeeting = { meetingId: string; shareTranscript: boolean; ownWraps: OwnWrap[]; recipients: PendingRecipient[]; team: PendingTeam | null };

export const MAX_PENDING_WRAPS = 500;

const RECEIVES_SQL = `(
  (m.visibility = 'people' AND EXISTS (SELECT 1 FROM meeting_shares s WHERE s.meeting_id = m.id AND s.email = u.email))
  OR (m.visibility = 'folder' AND EXISTS (
    SELECT 1 FROM folders f
     WHERE f.id = m.folder_id AND f.deleted_at IS NULL
       AND (f.is_public OR EXISTS (
         SELECT 1 FROM folder_members fm WHERE fm.folder_id = f.id AND fm.user_id = u.id AND fm.removed_at IS NULL
       ))
  ))
)`;

type PendingRow = { meeting_id: string; share_transcript: boolean; email: string; key_version: number; kind: SharedKeyKind; recorded: boolean };

export async function listPendingWraps(db: Db, userId: string, options: { meetingId?: string; limit?: number } = {}): Promise<PendingMeeting[]> {
  const result = await db.query<PendingRow>(
    `WITH owned AS (
       SELECT m.id, m.visibility, m.share_transcript, true AS mine
         FROM meetings m
         JOIN meeting_e2e e ON e.meeting_id = m.id
        WHERE m.owner_id = $1 AND m.deleted_at IS NULL AND ($2::text IS NULL OR m.id = $2)
       UNION
       SELECT m.id, m.visibility, m.share_transcript, false AS mine
         FROM users viewer
         JOIN meeting_shares shared ON shared.email = viewer.email
         JOIN meetings m ON m.id = shared.meeting_id
         JOIN meeting_e2e e ON e.meeting_id = m.id
        WHERE viewer.id = $1 AND m.owner_id <> $1
          AND m.visibility = 'people' AND m.deleted_at IS NULL AND ($2::text IS NULL OR m.id = $2)
          AND ${inCallSql("m", "$1")}
     ), audience AS (
       SELECT o.id AS meeting_id, o.share_transcript, o.mine, u.id AS user_id, u.email
         FROM owned o
         JOIN meeting_shares s ON s.meeting_id = o.id
         JOIN users u ON u.email = s.email
        WHERE o.visibility = 'people'
     ), keyed AS (
       SELECT a.meeting_id, a.share_transcript, a.mine, a.user_id, a.email, k.version
         FROM audience a
         CROSS JOIN LATERAL (SELECT max(version) AS version FROM user_keys WHERE user_id = a.user_id) k
        WHERE a.user_id <> $1 AND k.version IS NOT NULL
     )
     SELECT k.meeting_id, k.share_transcript, k.email, k.version AS key_version, wanted.kind,
            EXISTS (SELECT 1 FROM meetings recorded WHERE recorded.merged_into = k.meeting_id AND recorded.owner_id = k.user_id) AS recorded
       FROM keyed k
       CROSS JOIN LATERAL unnest(CASE WHEN k.share_transcript THEN ARRAY['summary', 'transcript'] ELSE ARRAY['summary'] END) AS wanted(kind)
      WHERE NOT EXISTS (
        SELECT 1 FROM meeting_key_wraps w
         WHERE w.meeting_id = k.meeting_id AND w.kind = wanted.kind AND w.user_id = k.user_id AND w.key_version = k.version
      )
        AND (k.mine OR EXISTS (
          SELECT 1 FROM meeting_key_wraps held WHERE held.meeting_id = k.meeting_id AND held.kind = wanted.kind AND held.user_id = $1
        ))
      ORDER BY k.meeting_id, k.email, wanted.kind
      LIMIT $3`,
    [userId, options.meetingId ?? null, options.limit ?? MAX_PENDING_WRAPS],
  );
  const meetings = new Map<string, PendingMeeting>();
  const entry = (meetingId: string, shareTranscript: boolean): PendingMeeting => {
    const meeting = meetings.get(meetingId) ?? { meetingId, shareTranscript, ownWraps: [], recipients: [], team: null };
    meetings.set(meetingId, meeting);
    return meeting;
  };
  for (const row of result.rows) {
    const meeting = entry(row.meeting_id, row.share_transcript);
    const last = meeting.recipients.at(-1);
    if (last?.email === row.email) last.kinds.push(row.kind);
    else meeting.recipients.push({ email: row.email, keyVersion: row.key_version, kinds: [row.kind], recorded: row.recorded });
  }
  const teams = await db.query<{ meeting_id: string; share_transcript: boolean; folder_id: string; team_key_version: number; kind: SharedKeyKind }>(
    `SELECT m.id AS meeting_id, m.share_transcript, m.folder_id, latest.version AS team_key_version, wanted.kind
       FROM meetings m
       JOIN meeting_e2e e ON e.meeting_id = m.id
       JOIN folders f ON f.id = m.folder_id AND f.deleted_at IS NULL
       CROSS JOIN LATERAL (SELECT max(version) AS version FROM team_keys WHERE folder_id = m.folder_id) latest
       CROSS JOIN LATERAL unnest(CASE WHEN m.share_transcript THEN ARRAY['summary', 'transcript'] ELSE ARRAY['summary'] END) AS wanted(kind)
      WHERE m.owner_id = $1 AND m.deleted_at IS NULL AND m.visibility = 'folder' AND latest.version IS NOT NULL
        AND ($2::text IS NULL OR m.id = $2)
        AND NOT EXISTS (
          SELECT 1 FROM meeting_team_wraps t
           WHERE t.meeting_id = m.id AND t.kind = wanted.kind AND t.folder_id = m.folder_id AND t.team_key_version = latest.version
        )
      ORDER BY m.id, wanted.kind
      LIMIT $3`,
    [userId, options.meetingId ?? null, options.limit ?? MAX_PENDING_WRAPS],
  );
  for (const row of teams.rows) {
    const meeting = entry(row.meeting_id, row.share_transcript);
    if (meeting.team) meeting.team.kinds.push(row.kind);
    else meeting.team = { folderId: row.folder_id, teamKeyVersion: row.team_key_version, kinds: [row.kind] };
  }
  if (meetings.size === 0) return [];
  const own = await db.query<{ meeting_id: string; kind: SharedKeyKind; key_version: number; wrap: Buffer }>(
    `SELECT meeting_id, kind, key_version, wrap FROM meeting_key_wraps
      WHERE meeting_id = ANY($1::text[]) AND user_id = $2 AND kind IN ('summary', 'transcript')
      ORDER BY meeting_id, kind`,
    [[...meetings.keys()], userId],
  );
  for (const row of own.rows) meetings.get(row.meeting_id)?.ownWraps.push({ kind: row.kind, keyVersion: row.key_version, wrap: encodeBytes(row.wrap) });
  return [...meetings.values()];
}

export async function dropRevokedWraps(db: Db, scope: { meetingId: string } | { folderId: string }): Promise<number> {
  const meetingId = "meetingId" in scope ? scope.meetingId : null;
  const folderId = "folderId" in scope ? scope.folderId : null;
  const result = await db.query(
    `DELETE FROM meeting_key_wraps w
      USING meetings m, users u
      WHERE m.id = w.meeting_id AND u.id = w.user_id AND w.user_id <> m.owner_id
        AND (m.id = $1 OR m.folder_id = $2::uuid)
        AND (w.kind = 'owner' OR (w.kind = 'transcript' AND NOT m.share_transcript) OR NOT ${RECEIVES_SQL})`,
    [meetingId, folderId],
  );
  const team = await db.query(
    `DELETE FROM meeting_team_wraps t
      USING meetings m
      WHERE m.id = t.meeting_id AND (m.id = $1 OR m.folder_id = $2::uuid OR t.folder_id = $2::uuid)
        AND (m.visibility <> 'folder' OR m.folder_id IS DISTINCT FROM t.folder_id OR (t.kind = 'transcript' AND NOT m.share_transcript))`,
    [meetingId, folderId],
  );
  const link = await db.query(
    `DELETE FROM meeting_link_wraps l
      USING meetings m
      WHERE m.id = l.meeting_id AND (m.id = $1 OR m.folder_id = $2::uuid)
        AND (m.visibility <> 'link' OR (l.kind = 'transcript' AND NOT m.share_transcript))`,
    [meetingId, folderId],
  );
  const members = folderId
    ? await db.query(
        `DELETE FROM team_key_wraps w
          WHERE w.folder_id = $1
            AND NOT EXISTS (SELECT 1 FROM folder_members fm WHERE fm.folder_id = w.folder_id AND fm.user_id = w.user_id AND fm.removed_at IS NULL)`,
        [folderId],
      )
    : null;
  return (result.rowCount ?? 0) + (team.rowCount ?? 0) + (link.rowCount ?? 0) + (members?.rowCount ?? 0);
}

export type ShareKeyState = "opens" | "waits-computer" | "never-signed-in";

export async function shareKeyStates(db: Db, meetingId: string): Promise<Map<string, ShareKeyState>> {
  const result = await db.query<{ email: string; version: number | null; held: boolean }>(
    `SELECT s.email, latest.version,
            EXISTS (
              SELECT 1 FROM meeting_key_wraps w
               WHERE w.meeting_id = s.meeting_id AND w.kind = 'summary' AND w.user_id = u.id AND w.key_version = latest.version
            ) AS held
       FROM meeting_shares s
       LEFT JOIN users u ON u.email = s.email
       LEFT JOIN LATERAL (SELECT max(version) AS version FROM user_keys WHERE user_id = u.id) latest ON true
      WHERE s.meeting_id = $1`,
    [meetingId],
  );
  return new Map(result.rows.map((row) => [row.email, row.held ? "opens" : row.version === null ? "never-signed-in" : "waits-computer"]));
}
