import type { GranolaSession } from "./mcp";
import {
  type GranolaFolder,
  type GranolaListedMeeting,
  type GranolaNote,
  type GranolaTemplate,
  parseAccount,
  parseFolders,
  parseMeetingPage,
  parseNotes,
  parseOwnTemplates,
  parseTranscriptPage,
} from "./parse";

const HISTORY_START = "2000-01-01";
const MEETING_PAGE_SIZE = 200;
const MAX_PAGES = 100;
const TRANSCRIPT_PAGE_CHARS = 80_000;
const MAX_TRANSCRIPT_PAGES = 60;
export const NOTES_BATCH_SIZE = 10;
const UPCOMING_MEETING_PREFIX = "evt_";

export type GranolaTranscript = { text: string; recorder: string | null };

export type GranolaClient = {
  account(): Promise<{ email: string; plan: string }>;
  folders(): Promise<GranolaFolder[]>;
  meetings(): Promise<GranolaListedMeeting[]>;
  notes(ids: string[]): Promise<GranolaNote[]>;
  transcript(id: string): Promise<GranolaTranscript>;
  templates(): Promise<GranolaTemplate[]>;
};

function dayAfter(now: Date): string {
  return new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
}

export function granolaClient(session: GranolaSession, now: () => Date = () => new Date()): GranolaClient {
  async function notesOf(ids: string[]): Promise<GranolaNote[]> {
    if (ids.length === 0) return [];
    const notes = parseNotes(await session.callTool("get_meetings", { meeting_ids: ids, attachments: "none", max_participants: 0 }));
    if (ids.length === 1) return notes;
    const found = new Set(notes.map((note) => note.id));
    const left = ids.filter((id) => !found.has(id));
    const middle = Math.ceil(left.length / 2);
    return [...notes, ...(await notesOf(left.slice(0, middle))), ...(await notesOf(left.slice(middle)))];
  }

  return {
    async account() {
      return parseAccount(await session.callTool("get_account_info", {}));
    },

    async folders() {
      const folders: GranolaFolder[] = [];
      let offset: number | null = 0;
      for (let page = 0; offset !== null && page < MAX_PAGES; page += 1) {
        const parsed = parseFolders(await session.callTool("list_meeting_folders", { limit: 100, offset }));
        folders.push(...parsed.folders);
        offset = parsed.nextOffset;
      }
      return folders;
    },

    async meetings() {
      const meetings: GranolaListedMeeting[] = [];
      const seen = new Set<string>();
      let cursor: string | null = "";
      for (let page = 0; cursor !== null && page < MAX_PAGES; page += 1) {
        const args: Record<string, unknown> = {
          time_range: "custom",
          from_date: HISTORY_START,
          to_date: dayAfter(now()),
          limit: MEETING_PAGE_SIZE,
          max_participants: 0,
          involvement: { captured_by_me: true, listed_as_participant: true },
        };
        if (cursor) args.cursor = cursor;
        const parsed = parseMeetingPage(await session.callTool("list_meetings", args));
        for (const meeting of parsed.meetings) {
          if (seen.has(meeting.id) || meeting.id.startsWith(UPCOMING_MEETING_PREFIX)) continue;
          seen.add(meeting.id);
          meetings.push(meeting);
        }
        cursor = parsed.nextCursor;
      }
      return meetings;
    },

    notes: notesOf,

    async transcript(id) {
      let text = "";
      let recorder: string | null = null;
      let offset: number | null = 0;
      for (let page = 0; offset !== null && page < MAX_TRANSCRIPT_PAGES; page += 1) {
        const parsed = parseTranscriptPage(
          await session.callTool("get_meeting_transcript", { meeting_ids: [id], max_chars: TRANSCRIPT_PAGE_CHARS, include_timestamps: true, offset }),
        );
        text += parsed.text;
        recorder ??= parsed.recorder;
        offset = parsed.nextOffset;
      }
      return { text, recorder };
    },

    async templates() {
      return parseOwnTemplates(await session.callTool("list_templates", {}));
    },
  };
}
