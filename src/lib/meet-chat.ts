import type { Pool } from "pg";
import { loadCapturePreferences } from "./capture-preferences";
import { meetingCipher } from "./content";
import { badRequest } from "./errors";
import { liveRecording, looksLikeIconText } from "./speaker-turns";
import type { User } from "./users";

export const MEET_CHAT_LIMITS = {
  messagesPerBatch: 200,
  keyChars: 160,
  authorChars: 120,
  textChars: 4000,
  roomChars: 40,
  oldestMessageMs: 6 * 60 * 60 * 1000,
  futureSlackMs: 60 * 1000,
  beforeMeetingMs: 60 * 1000,
  sameMessageWindowMs: 3 * 60 * 1000,
};

export const CHAT_KEY_PREFIX = "chat-";

export type MeetChatInput = { key: string; author: string; self: boolean; text: string; at: number };
export type MeetChatBatch = { room: string; messages: MeetChatInput[] };
export type MeetChatResponse = { recording: boolean; meetingId: string | null; now: number; kept: number };

const ROOM_PATTERN = /^[a-z0-9-]*$/;

const oneLine = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

export function parseMeetChatBatch(body: Record<string, unknown>, now: number): MeetChatBatch {
  const room = typeof body.room === "string" ? body.room.trim().toLowerCase().slice(0, MEET_CHAT_LIMITS.roomChars) : "";
  if (!ROOM_PATTERN.test(room)) throw badRequest("Informe room com o código da reunião.");
  const raw = Array.isArray(body.messages) ? body.messages.slice(0, MEET_CHAT_LIMITS.messagesPerBatch) : [];
  const messages: MeetChatInput[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const key = typeof record.key === "string" ? record.key.trim() : "";
    const self = record.self === true;
    const author = self ? "" : oneLine(record.author, MEET_CHAT_LIMITS.authorChars + 1);
    const text = typeof record.text === "string" ? record.text.replace(/\r\n?/g, "\n").trim() : "";
    const at = typeof record.at === "number" && Number.isSafeInteger(record.at) && record.at > 0 ? record.at : null;
    if (!key || key.length > MEET_CHAT_LIMITS.keyChars || (!self && !author) || author.length > MEET_CHAT_LIMITS.authorChars || looksLikeIconText(author)) continue;
    if (!text || text.length > MEET_CHAT_LIMITS.textChars || at === null) continue;
    if (at < now - MEET_CHAT_LIMITS.oldestMessageMs || at > now + MEET_CHAT_LIMITS.futureSlackMs) continue;
    messages.push({ key, author, self, text, at });
  }
  return { room, messages };
}

type ChatLineRow = { speaker: string; text: string; at: Date };

function sameMessage(left: { author: string; text: string; at: number }, right: { author: string; text: string; at: number }): boolean {
  return left.author === right.author && left.text === right.text && Math.abs(left.at - right.at) <= MEET_CHAT_LIMITS.sameMessageWindowMs;
}

async function unseenMessages(pool: Pool, meetingId: string, messages: MeetChatInput[]): Promise<MeetChatInput[]> {
  if (messages.length === 0) return [];
  const times = messages.map((message) => message.at);
  const stored = await pool.query<ChatLineRow>(
    `SELECT speaker, text, at FROM transcript_lines
     WHERE meeting_id = $1 AND source = 'chat'
       AND at BETWEEN to_timestamp($2::double precision / 1000) AND to_timestamp($3::double precision / 1000)`,
    [meetingId, Math.min(...times) - MEET_CHAT_LIMITS.sameMessageWindowMs, Math.max(...times) + MEET_CHAT_LIMITS.sameMessageWindowMs],
  );
  const cipher = await meetingCipher(pool, meetingId);
  const seen = stored.rows.map((row) => ({ author: cipher.open(row.speaker), text: cipher.open(row.text), at: row.at.getTime() }));
  const unseen: MeetChatInput[] = [];
  for (const [index, message] of messages.entries()) {
    if (seen.some((line) => sameMessage(line, message))) continue;
    if (messages.slice(0, index).some((earlier) => sameMessage(earlier, message))) continue;
    unseen.push(message);
  }
  return unseen;
}

export async function handleMeetChatBatch(pool: Pool, user: User, batch: MeetChatBatch, now: Date): Promise<MeetChatResponse> {
  const nowMillis = now.getTime();
  const live = await liveRecording(pool, user.id);
  if (!live) return { recording: false, meetingId: null, now: nowMillis, kept: 0 };
  const since = live.started_at.getTime() - MEET_CHAT_LIMITS.beforeMeetingMs;
  const consent = (await loadCapturePreferences(pool, user.id)).consentMessage.replace(/\s+/g, " ").trim();
  const ownName = user.name.replace(/\s+/g, " ").trim().slice(0, MEET_CHAT_LIMITS.authorChars) || user.email;
  const messages = batch.messages
    .filter((message) => message.at >= since && message.text.replace(/\s+/g, " ").trim() !== consent)
    .map((message) => (message.self ? { ...message, author: ownName } : message));
  const fresh = await unseenMessages(pool, live.id, messages);
  let kept = 0;
  if (fresh.length > 0) {
    const cipher = await meetingCipher(pool, live.id);
    const result = await pool.query(
      `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text)
       SELECT $1, $2 || m.key, to_timestamp(m.at_ms::double precision / 1000), 'chat', m.author, m.text
       FROM unnest($3::text[], $4::text[], $5::text[], $6::bigint[]) AS m(key, author, text, at_ms)
       ON CONFLICT (meeting_id, key) DO NOTHING`,
      [
        live.id,
        CHAT_KEY_PREFIX,
        fresh.map((message) => message.key),
        fresh.map((message) => cipher.label(message.author)),
        fresh.map((message) => cipher.seal(message.text)),
        fresh.map((message) => message.at),
      ],
    );
    kept = result.rowCount ?? 0;
  }
  return { recording: true, meetingId: live.id, now: nowMillis, kept };
}
