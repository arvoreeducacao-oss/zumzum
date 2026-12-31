import type { Pool } from "pg";
import { inCallSql } from "./call-members";
import { withTransaction, type Db } from "./db";
import { badRequest, forbidden, HttpError, notFound } from "./errors";
import { normalizeEmail } from "./identity";
import { encodeBytes } from "./e2e-keys";
import type { MeetingAccess } from "./authz";

export const MEETING_KEY_KINDS = ["owner", "summary", "transcript"] as const;
export type MeetingKeyKind = (typeof MEETING_KEY_KINDS)[number];

export const SEALED_FIELDS = {
  title: "summary",
  participants: "summary",
  summary: "summary",
  tasks: "summary",
  speakers: "transcript",
  ownerNotes: "owner",
  linkSecret: "owner",
} as const satisfies Record<string, MeetingKeyKind>;
export type SealedField = keyof typeof SEALED_FIELDS;

export const MEETING_WRAP_BYTES = 80;
export const MAX_SEALED_TEXT = 192 * 1024;
export const MAX_WRAPS_PER_CALL = 60;
export const MINUTES_PER_DAY = 1440;

const SEALED_TEXT = /^e2e:v1:[A-Za-z0-9_-]{54,}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export type WrapInput = { email: string; kind: MeetingKeyKind; keyVersion: number; wrap: Buffer };
export type TeamWrapInput = { kind: "summary" | "transcript"; teamKeyVersion: number; wrap: Buffer };
export type LinkWrapInput = { kind: "summary" | "transcript"; sealed: string };

export type MeetingSealUpdate = { fields: Partial<Record<SealedField, string>>; wraps: WrapInput[]; teamWraps?: TeamWrapInput[]; linkWraps?: LinkWrapInput[] };

export type SealedMeeting = {
  id: string;
  format: number;
  fields: Partial<Record<SealedField, string>>;
  wraps: { kind: MeetingKeyKind; keyVersion: number; wrap: string }[];
  teamWraps: { kind: MeetingKeyKind; folderId: string; teamKeyVersion: number; wrap: string }[];
  linkWraps: { kind: MeetingKeyKind; sealed: string }[];
  blocks: { minute: number; sealed: string }[] | null;
  changedAt: string;
};

export function isSealedText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_SEALED_TEXT && SEALED_TEXT.test(value);
}

function isKind(value: unknown): value is MeetingKeyKind {
  return typeof value === "string" && (MEETING_KEY_KINDS as readonly string[]).includes(value);
}

function isField(value: string): value is SealedField {
  return Object.hasOwn(SEALED_FIELDS, value);
}

export function parseSealedFields(value: unknown): Partial<Record<SealedField, string>> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw badRequest("Envie os campos como um objeto.", "invalid-fields");
  const fields: Partial<Record<SealedField, string>> = {};
  for (const [name, sealed] of Object.entries(value)) {
    if (!isField(name)) throw badRequest("Esse campo não existe numa reunião cifrada.", "invalid-field");
    if (!isSealedText(sealed)) throw badRequest("O servidor só guarda campo cifrado no app.", "not-sealed");
    fields[name] = sealed;
  }
  return fields;
}

export function parseWraps(value: unknown, max: number = MAX_WRAPS_PER_CALL): WrapInput[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw badRequest("Envie as chaves embrulhadas numa lista.", "invalid-wraps");
  const seen = new Set<string>();
  return value.map((item) => {
    const entry = item as { email?: unknown; kind?: unknown; keyVersion?: unknown; wrap?: unknown };
    const email = typeof entry?.email === "string" ? normalizeEmail(entry.email) : null;
    if (!email || !isKind(entry.kind)) throw badRequest("Cada chave precisa de e-mail e tipo.", "invalid-wraps");
    if (typeof entry.keyVersion !== "number" || !Number.isInteger(entry.keyVersion) || entry.keyVersion < 1) throw badRequest("Informe a versão da chave de quem recebe.", "invalid-wraps");
    if (typeof entry.wrap !== "string" || !BASE64URL.test(entry.wrap)) throw badRequest("A chave embrulhada veio num formato que não conheço.", "invalid-wraps");
    const wrap = Buffer.from(entry.wrap, "base64url");
    if (wrap.length !== MEETING_WRAP_BYTES) throw badRequest("A chave embrulhada veio num formato que não conheço.", "invalid-wraps");
    const key = `${email}/${entry.kind}`;
    if (seen.has(key)) throw badRequest("A mesma chave veio duas vezes.", "invalid-wraps");
    seen.add(key);
    return { email, kind: entry.kind, keyVersion: entry.keyVersion, wrap };
  });
}

export function parseTeamWraps(value: unknown): TeamWrapInput[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 2) throw badRequest("Envie as chaves do time numa lista.", "invalid-team-wraps");
  const seen = new Set<string>();
  return value.map((item) => {
    const entry = item as { kind?: unknown; teamKeyVersion?: unknown; wrap?: unknown };
    if (entry?.kind !== "summary" && entry?.kind !== "transcript") throw badRequest("O time só recebe a chave do resumo e a da transcrição.", "invalid-team-wraps");
    if (typeof entry.teamKeyVersion !== "number" || !Number.isInteger(entry.teamKeyVersion) || entry.teamKeyVersion < 1) throw badRequest("Informe a versão da chave do time.", "invalid-team-wraps");
    if (typeof entry.wrap !== "string" || !BASE64URL.test(entry.wrap)) throw badRequest("A chave embrulhada veio num formato que não conheço.", "invalid-team-wraps");
    const wrap = Buffer.from(entry.wrap, "base64url");
    if (wrap.length !== MEETING_WRAP_BYTES) throw badRequest("A chave embrulhada veio num formato que não conheço.", "invalid-team-wraps");
    if (seen.has(entry.kind)) throw badRequest("A mesma chave veio duas vezes.", "invalid-team-wraps");
    seen.add(entry.kind);
    return { kind: entry.kind, teamKeyVersion: entry.teamKeyVersion, wrap };
  });
}

const LINK_WRAP_CHARS = 512;

export function parseLinkWraps(value: unknown): LinkWrapInput[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 2) throw badRequest("Envie as chaves do link numa lista.", "invalid-link-wraps");
  const seen = new Set<string>();
  return value.map((item) => {
    const entry = item as { kind?: unknown; sealed?: unknown };
    if (entry?.kind !== "summary" && entry?.kind !== "transcript") throw badRequest("O link só leva a chave do resumo e a da transcrição.", "invalid-link-wraps");
    if (typeof entry.sealed !== "string" || entry.sealed.length > LINK_WRAP_CHARS || !isSealedText(entry.sealed)) throw badRequest("A chave do link veio num formato que não conheço.", "invalid-link-wraps");
    if (seen.has(entry.kind)) throw badRequest("A mesma chave veio duas vezes.", "invalid-link-wraps");
    seen.add(entry.kind);
    return { kind: entry.kind, sealed: entry.sealed };
  });
}

export function parseMinute(value: string): number {
  const minute = /^\d{1,4}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(minute) || minute < 0 || minute >= MINUTES_PER_DAY) throw badRequest("Esse minuto não existe na reunião.", "invalid-minute");
  return minute;
}

type OwnedMeeting = { visibility: string; folder_id: string | null; share_transcript: boolean };

type SealerMeeting = OwnedMeeting & { owner_id: string; in_call: boolean };

const ONLY_OWNER_KEEPS_KEYS = "Só quem é dono da reunião guarda as chaves dela.";

async function sealerMeeting(db: Db, meetingId: string, userId: string): Promise<SealerMeeting> {
  const result = await db.query<SealerMeeting>(
    `SELECT m.owner_id, m.visibility, m.folder_id, m.share_transcript,
            ${inCallSql("m", "$2::uuid")} AS in_call
       FROM meetings m WHERE m.id = $1 AND m.deleted_at IS NULL FOR UPDATE OF m`,
    [meetingId, userId],
  );
  const row = result.rows[0];
  if (!row) throw notFound("Não encontrei essa reunião.");
  return row;
}

async function ownedMeeting(db: Db, meetingId: string, ownerId: string): Promise<OwnedMeeting> {
  const result = await db.query<OwnedMeeting & { owner_id: string }>(
    "SELECT owner_id, visibility, folder_id, share_transcript FROM meetings WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
    [meetingId],
  );
  const row = result.rows[0];
  if (!row) throw notFound("Não encontrei essa reunião.");
  if (row.owner_id !== ownerId) throw forbidden(ONLY_OWNER_KEEPS_KEYS);
  return row;
}

type Recipient = { id: string; email: string; latest: number | null; member: boolean; shared: boolean };

async function lockRecipientKeys(db: Db, emails: string[]): Promise<void> {
  if (emails.length === 0) return;
  await db.query(
    `SELECT pg_advisory_xact_lock_shared(hashtext('user-keys:' || u.id::text))
       FROM (SELECT id FROM users WHERE email = ANY($1::text[]) ORDER BY id) AS u`,
    [emails],
  );
}

async function recipientsFor(db: Db, meetingId: string, folderId: string | null, emails: string[]): Promise<Map<string, Recipient>> {
  await lockRecipientKeys(db, emails);
  const result = await db.query<{ id: string; email: string; latest: number | null; member: boolean; shared: boolean }>(
    `SELECT u.id, u.email,
            (SELECT max(k.version) FROM user_keys k WHERE k.user_id = u.id) AS latest,
            EXISTS (
              SELECT 1 FROM folders f
               WHERE f.id = $2 AND f.deleted_at IS NULL
                 AND (f.is_public OR EXISTS (
                   SELECT 1 FROM folder_members fm WHERE fm.folder_id = f.id AND fm.user_id = u.id AND fm.removed_at IS NULL
                 ))
            ) AS member,
            EXISTS (SELECT 1 FROM meeting_shares s WHERE s.meeting_id = $1 AND s.email = u.email) AS shared
       FROM users u
      WHERE u.email = ANY($3::text[])`,
    [meetingId, folderId, emails],
  );
  return new Map(result.rows.map((row) => [row.email, row]));
}

function mayReceive(meeting: OwnedMeeting, ownerId: string, recipient: Recipient, kind: MeetingKeyKind): boolean {
  if (recipient.id === ownerId) return true;
  if (kind === "owner") return false;
  if (kind === "transcript" && !meeting.share_transcript) return false;
  if (meeting.visibility === "folder") return recipient.member;
  if (meeting.visibility === "people") return recipient.shared;
  return false;
}

export async function sealMeeting(pool: Pool, meetingId: string, owner: { id: string }, update: MeetingSealUpdate): Promise<{ fields: SealedField[]; wraps: number; teamWraps: number; linkWraps: number }> {
  return withTransaction(pool, (db) => sealMeetingIn(db, meetingId, owner, update));
}

async function sealAsParticipant(db: Db, meetingId: string, meeting: SealerMeeting, participantId: string, update: MeetingSealUpdate): Promise<{ fields: SealedField[]; wraps: number; teamWraps: number; linkWraps: number }> {
  if (!meeting.in_call || meeting.visibility !== "people") throw forbidden(ONLY_OWNER_KEEPS_KEYS);
  if ((update.teamWraps ?? []).length > 0 || update.linkWraps !== undefined) {
    throw forbidden("Quem participou da chamada só entrega a chave para as pessoas que podem ver.");
  }
  const held = await db.query<{ kind: MeetingKeyKind }>("SELECT kind FROM meeting_key_wraps WHERE meeting_id = $1 AND user_id = $2 AND kind IN ('summary', 'transcript')", [meetingId, participantId]);
  const heldKinds = new Set(held.rows.map((row) => row.kind));
  if (heldKinds.size === 0) throw new HttpError(409, "not-sealed-meeting", "Essa reunião ainda não tem as chaves guardadas.");
  const fields = Object.keys(update.fields) as SealedField[];
  if (fields.some((field) => field === "participants" || !heldKinds.has(SEALED_FIELDS[field]))) throw forbidden("Só quem é dono da reunião muda essa parte dela.");
  const recipients = await recipientsFor(db, meetingId, meeting.folder_id, [...new Set(update.wraps.map((wrap) => wrap.email))]);
  for (const wrap of update.wraps) {
    const recipient = recipients.get(wrap.email);
    if (!recipient || recipient.latest === null) throw new HttpError(409, "no-key", "Essa pessoa ainda não abriu o app novo.");
    if (recipient.latest !== wrap.keyVersion) throw new HttpError(409, "stale-key", "A chave dessa pessoa mudou. Atualize e tente de novo.");
    if (recipient.id === meeting.owner_id || recipient.id === participantId || !heldKinds.has(wrap.kind) || !mayReceive(meeting, meeting.owner_id, recipient, wrap.kind)) {
      throw forbidden("Essa pessoa não tem acesso a essa parte da reunião.");
    }
  }
  if (update.wraps.length > 0) {
    await db.query(
      `INSERT INTO meeting_key_wraps (meeting_id, kind, user_id, key_version, wrap)
       SELECT $1, w.kind, w.user_id, w.key_version, w.wrap
         FROM unnest($2::text[], $3::uuid[], $4::int[], $5::bytea[]) AS w (kind, user_id, key_version, wrap)
       ON CONFLICT (meeting_id, kind, user_id) DO UPDATE SET key_version = EXCLUDED.key_version, wrap = EXCLUDED.wrap, created_at = now()
        WHERE meeting_key_wraps.key_version < EXCLUDED.key_version`,
      [
        meetingId,
        update.wraps.map((wrap) => wrap.kind),
        update.wraps.map((wrap) => recipients.get(wrap.email)!.id),
        update.wraps.map((wrap) => wrap.keyVersion),
        update.wraps.map((wrap) => wrap.wrap),
      ],
    );
  }
  if (fields.length > 0) {
    await db.query("UPDATE meeting_e2e SET sealed_fields = sealed_fields || $2::jsonb, updated_at = now() WHERE meeting_id = $1", [meetingId, JSON.stringify(update.fields)]);
  }
  return { fields, wraps: update.wraps.length, teamWraps: 0, linkWraps: 0 };
}

export async function sealMeetingIn(db: Db, meetingId: string, owner: { id: string }, update: MeetingSealUpdate): Promise<{ fields: SealedField[]; wraps: number; teamWraps: number; linkWraps: number }> {
  const sealer = await sealerMeeting(db, meetingId, owner.id);
  if (sealer.owner_id !== owner.id) return sealAsParticipant(db, meetingId, sealer, owner.id, update);
  const meeting: OwnedMeeting = sealer;
  const recipients = await recipientsFor(db, meetingId, meeting.folder_id, [...new Set(update.wraps.map((wrap) => wrap.email))]);
  for (const wrap of update.wraps) {
    const recipient = recipients.get(wrap.email);
    if (!recipient || recipient.latest === null) throw new HttpError(409, "no-key", "Essa pessoa ainda não abriu o app novo.");
    if (recipient.latest !== wrap.keyVersion) throw new HttpError(409, "stale-key", "A chave dessa pessoa mudou. Atualize e tente de novo.");
    if (!mayReceive(meeting, owner.id, recipient, wrap.kind)) throw forbidden("Essa pessoa não tem acesso a essa parte da reunião.");
  }
  const existing = await db.query("SELECT 1 FROM meeting_e2e WHERE meeting_id = $1", [meetingId]);
  if (existing.rows.length === 0 && !update.wraps.some((wrap) => wrap.kind === "owner" && recipients.get(wrap.email)?.id === owner.id)) {
    throw badRequest("A primeira gravação precisa da chave do dono.", "owner-wrap-required");
  }
  await db.query(
    `INSERT INTO meeting_e2e (meeting_id, sealed_fields) VALUES ($1, $2::jsonb)
     ON CONFLICT (meeting_id) DO UPDATE SET sealed_fields = meeting_e2e.sealed_fields || EXCLUDED.sealed_fields, updated_at = now()`,
    [meetingId, JSON.stringify(update.fields)],
  );
  if (update.wraps.length > 0) {
    await db.query(
      `INSERT INTO meeting_key_wraps (meeting_id, kind, user_id, key_version, wrap)
       SELECT $1, w.kind, w.user_id, w.key_version, w.wrap
         FROM unnest($2::text[], $3::uuid[], $4::int[], $5::bytea[]) AS w (kind, user_id, key_version, wrap)
       ON CONFLICT (meeting_id, kind, user_id) DO UPDATE SET key_version = EXCLUDED.key_version, wrap = EXCLUDED.wrap, created_at = now()`,
      [
        meetingId,
        update.wraps.map((wrap) => wrap.kind),
        update.wraps.map((wrap) => recipients.get(wrap.email)!.id),
        update.wraps.map((wrap) => wrap.keyVersion),
        update.wraps.map((wrap) => wrap.wrap),
      ],
    );
  }
  const teamWraps = update.teamWraps ?? [];
  if (teamWraps.length > 0) {
    if (meeting.visibility !== "folder" || !meeting.folder_id) throw forbidden("Essa reunião não está num time.");
    const latest = await db.query<{ version: number | null }>("SELECT max(version) AS version FROM team_keys WHERE folder_id = $1", [meeting.folder_id]);
    const version = latest.rows[0]?.version ?? null;
    for (const teamWrap of teamWraps) {
      if (teamWrap.kind === "transcript" && !meeting.share_transcript) throw forbidden("A transcrição desta reunião não é compartilhada.");
      if (version === null || teamWrap.teamKeyVersion !== version) throw new HttpError(409, "stale-team-key", "A chave do time mudou. Atualize e tente de novo.");
    }
    await db.query(
      `INSERT INTO meeting_team_wraps (meeting_id, kind, folder_id, team_key_version, wrap)
       SELECT $1, w.kind, $2, w.team_key_version, w.wrap
         FROM unnest($3::text[], $4::int[], $5::bytea[]) AS w (kind, team_key_version, wrap)
       ON CONFLICT (meeting_id, kind) DO UPDATE SET folder_id = EXCLUDED.folder_id, team_key_version = EXCLUDED.team_key_version, wrap = EXCLUDED.wrap, created_at = now()`,
      [meetingId, meeting.folder_id, teamWraps.map((wrap) => wrap.kind), teamWraps.map((wrap) => wrap.teamKeyVersion), teamWraps.map((wrap) => wrap.wrap)],
    );
  }
  const linkWraps = update.linkWraps;
  if (linkWraps !== undefined) {
    if (meeting.visibility !== "link") throw forbidden("Essa reunião não está aberta para quem tem o link.");
    if (linkWraps.some((wrap) => wrap.kind === "transcript") && !meeting.share_transcript) throw forbidden("A transcrição desta reunião não é compartilhada.");
    await db.query("DELETE FROM meeting_link_wraps WHERE meeting_id = $1", [meetingId]);
    if (linkWraps.length > 0) {
      await db.query(
        `INSERT INTO meeting_link_wraps (meeting_id, kind, sealed, created_by)
         SELECT $1, w.kind, w.sealed, $2 FROM unnest($3::text[], $4::text[]) AS w (kind, sealed)`,
        [meetingId, owner.id, linkWraps.map((wrap) => wrap.kind), linkWraps.map((wrap) => wrap.sealed)],
      );
    }
  }
  return { fields: Object.keys(update.fields) as SealedField[], wraps: update.wraps.length, teamWraps: teamWraps.length, linkWraps: linkWraps?.length ?? 0 };
}

export async function saveTranscriptBlock(pool: Pool, meetingId: string, owner: { id: string }, minute: number, sealed: string): Promise<void> {
  await withTransaction(pool, async (db) => {
    await ownedMeeting(db, meetingId, owner.id);
    const result = await db.query(
      `INSERT INTO meeting_transcript_blocks (meeting_id, minute, sealed)
       SELECT $1, $2, $3 WHERE EXISTS (SELECT 1 FROM meeting_e2e WHERE meeting_id = $1)
       ON CONFLICT (meeting_id, minute) DO UPDATE SET sealed = EXCLUDED.sealed, updated_at = now()`,
      [meetingId, minute, sealed],
    );
    if ((result.rowCount ?? 0) === 0) throw new HttpError(409, "not-sealed-meeting", "Essa reunião ainda não tem as chaves guardadas.");
  });
}

export function kindsFor(access: MeetingAccess): MeetingKeyKind[] {
  const kinds: MeetingKeyKind[] = ["summary"];
  if (access.canReadTranscript) kinds.push("transcript");
  if (access.canReadOwnerNotes) kinds.push("owner");
  return kinds;
}

const CHANGED_AT_FORMAT = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

function changedAtSql(withBlocks: string): string {
  return `to_char(GREATEST(e.updated_at, CASE WHEN ${withBlocks} THEN COALESCE((SELECT max(b.updated_at) FROM meeting_transcript_blocks b WHERE b.meeting_id = e.meeting_id), e.updated_at) ELSE e.updated_at END) AT TIME ZONE 'UTC', ${CHANGED_AT_FORMAT})`;
}

async function readChangedAt(db: Db, meetingId: string, withBlocks: boolean): Promise<string> {
  const found = await db.query<{ changed_at: string }>(`SELECT ${changedAtSql("$2::boolean")} AS changed_at FROM meeting_e2e e WHERE e.meeting_id = $1`, [meetingId, withBlocks]);
  return found.rows[0]?.changed_at ?? "";
}

export async function readSealedMeeting(db: Db, meetingId: string, viewerId: string, access: MeetingAccess): Promise<SealedMeeting | null> {
  const kinds = kindsFor(access);
  const head = await db.query<{ format: number; sealed_fields: Record<string, string> }>("SELECT format, sealed_fields FROM meeting_e2e WHERE meeting_id = $1", [meetingId]);
  const row = head.rows[0];
  if (!row) return null;
  const wraps = await db.query<{ kind: MeetingKeyKind; key_version: number; wrap: Buffer }>(
    "SELECT kind, key_version, wrap FROM meeting_key_wraps WHERE meeting_id = $1 AND user_id = $2 AND kind = ANY($3::text[]) ORDER BY kind",
    [meetingId, viewerId, kinds],
  );
  const team = await db.query<{ kind: MeetingKeyKind; folder_id: string; team_key_version: number; wrap: Buffer }>(
    `SELECT t.kind, t.folder_id, t.team_key_version, t.wrap
       FROM meeting_team_wraps t
       JOIN meetings m ON m.id = t.meeting_id AND m.visibility = 'folder' AND m.folder_id = t.folder_id
      WHERE t.meeting_id = $1 AND t.kind = ANY($2::text[])
        AND EXISTS (SELECT 1 FROM team_key_wraps w WHERE w.folder_id = t.folder_id AND w.team_key_version = t.team_key_version AND w.user_id = $3)
        AND EXISTS (SELECT 1 FROM folder_members fm WHERE fm.folder_id = t.folder_id AND fm.user_id = $3 AND fm.removed_at IS NULL)
      ORDER BY t.kind`,
    [meetingId, kinds, viewerId],
  );
  const link = await db.query<{ kind: MeetingKeyKind; sealed: string }>(
    `SELECT l.kind, l.sealed
       FROM meeting_link_wraps l
       JOIN meetings m ON m.id = l.meeting_id AND m.visibility = 'link'
      WHERE l.meeting_id = $1 AND l.kind = ANY($2::text[])
      ORDER BY l.kind`,
    [meetingId, kinds],
  );
  if (wraps.rows.length === 0 && team.rows.length === 0 && link.rows.length === 0) return null;
  const opened = new Set([...wraps.rows, ...team.rows, ...link.rows].map((wrap) => wrap.kind));
  const fields: Partial<Record<SealedField, string>> = {};
  for (const [name, sealed] of Object.entries(row.sealed_fields)) {
    if (isField(name) && opened.has(SEALED_FIELDS[name])) fields[name] = sealed;
  }
  let blocks: SealedMeeting["blocks"] = null;
  if (opened.has("transcript")) {
    const found = await db.query<{ minute: number; sealed: string }>("SELECT minute, sealed FROM meeting_transcript_blocks WHERE meeting_id = $1 ORDER BY minute", [meetingId]);
    blocks = found.rows;
  }
  return {
    id: meetingId,
    format: row.format,
    fields,
    wraps: wraps.rows.map((wrap) => ({ kind: wrap.kind, keyVersion: wrap.key_version, wrap: encodeBytes(wrap.wrap) })),
    teamWraps: team.rows.map((wrap) => ({ kind: wrap.kind, folderId: wrap.folder_id, teamKeyVersion: wrap.team_key_version, wrap: encodeBytes(wrap.wrap) })),
    linkWraps: link.rows.map((wrap) => ({ kind: wrap.kind, sealed: wrap.sealed })),
    blocks,
    changedAt: await readChangedAt(db, meetingId, opened.has("transcript")),
  };
}

export const MAX_SEALED_HEADS = 100;
export const MAX_SEALED_HEADS_WITH_TASKS = 30;

export type SealedHead = {
  id: string;
  fields: Partial<Record<"title" | "participants" | "tasks" | "summary", string>>;
  wrap: { keyVersion: number; wrap: string } | null;
  teamWrap: { folderId: string; teamKeyVersion: number; wrap: string } | null;
  changedAt: string;
};

export function parseHeadIds(values: string[], limit = MAX_SEALED_HEADS): string[] {
  const ids = [...new Set(values.map((value) => value.trim()).filter((value) => value.length > 0 && value.length <= 64))];
  if (ids.length === 0 || ids.length > limit) throw badRequest(`Envie de 1 a ${limit} reuniões.`, "invalid-ids");
  return ids;
}

export function summaryKeyHeldSql(viewer: string): string {
  return `(EXISTS (SELECT 1 FROM meeting_key_wraps p WHERE p.meeting_id = e.meeting_id AND p.user_id = ${viewer} AND p.kind = 'summary') OR EXISTS (${teamWrapHeldSql("summary", viewer)}))`;
}

function teamWrapHeldSql(kind: string, viewer = "$2"): string {
  return `SELECT t.folder_id, t.team_key_version, t.wrap
       FROM meeting_team_wraps t
       JOIN meetings m ON m.id = t.meeting_id AND m.visibility = 'folder' AND m.folder_id = t.folder_id
      WHERE t.meeting_id = e.meeting_id AND t.kind = '${kind}'
        AND EXISTS (SELECT 1 FROM team_key_wraps k WHERE k.folder_id = t.folder_id AND k.team_key_version = t.team_key_version AND k.user_id = ${viewer})
        AND EXISTS (SELECT 1 FROM folder_members fm WHERE fm.folder_id = t.folder_id AND fm.user_id = ${viewer} AND fm.removed_at IS NULL)`;
}

export async function readSealedHeads(db: Db, ids: string[], viewerId: string, withTasks = false, withSummary = false): Promise<SealedHead[]> {
  const transcriptKey = `(EXISTS (SELECT 1 FROM meeting_key_wraps t WHERE t.meeting_id = e.meeting_id AND t.user_id = $2 AND t.kind = 'transcript') OR EXISTS (${teamWrapHeldSql("transcript")}))`;
  const found = await db.query<{
    meeting_id: string;
    title: string | null;
    participants: string | null;
    tasks: string | null;
    summary: string | null;
    key_version: number | null;
    wrap: Buffer | null;
    folder_id: string | null;
    team_key_version: number | null;
    team_wrap: Buffer | null;
    changed_at: string;
  }>(
    `SELECT e.meeting_id, e.sealed_fields ->> 'title' AS title, e.sealed_fields ->> 'participants' AS participants, ${withTasks ? "e.sealed_fields ->> 'tasks'" : "NULL"} AS tasks, ${withSummary ? "e.sealed_fields ->> 'summary'" : "NULL"} AS summary, w.key_version, w.wrap,
            tw.folder_id, tw.team_key_version, tw.wrap AS team_wrap,
            ${changedAtSql(transcriptKey)} AS changed_at
       FROM meeting_e2e e
       LEFT JOIN meeting_key_wraps w ON w.meeting_id = e.meeting_id AND w.user_id = $2 AND w.kind = 'summary'
       LEFT JOIN LATERAL (${teamWrapHeldSql("summary")} LIMIT 1) tw ON w.wrap IS NULL
      WHERE e.meeting_id = ANY($1::text[]) AND (w.wrap IS NOT NULL OR tw.wrap IS NOT NULL)`,
    [ids, viewerId],
  );
  return found.rows.map((row) => ({
    id: row.meeting_id,
    fields: { ...(row.title ? { title: row.title } : {}), ...(row.participants ? { participants: row.participants } : {}), ...(row.tasks ? { tasks: row.tasks } : {}), ...(row.summary ? { summary: row.summary } : {}) },
    wrap: row.wrap && row.key_version !== null ? { keyVersion: row.key_version, wrap: encodeBytes(row.wrap) } : null,
    teamWrap: !row.wrap && row.team_wrap && row.folder_id && row.team_key_version !== null ? { folderId: row.folder_id, teamKeyVersion: row.team_key_version, wrap: encodeBytes(row.team_wrap) } : null,
    changedAt: row.changed_at,
  }));
}
