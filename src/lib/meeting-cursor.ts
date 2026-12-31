import { isMeetingId } from "./ids";
import type { MeetingListCursor } from "./meetings";

export function encodeMeetingCursor(cursor: MeetingListCursor): string {
  return Buffer.from(JSON.stringify([cursor.startedAtMicros, cursor.id])).toString("base64url");
}

export function parseMeetingCursor(raw: string): MeetingListCursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (Array.isArray(parsed) && Number.isSafeInteger(parsed[0]) && isMeetingId(parsed[1])) {
      return { startedAtMicros: parsed[0] as number, id: parsed[1] };
    }
  } catch {}
  return null;
}
