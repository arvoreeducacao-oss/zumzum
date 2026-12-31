import type { Db } from "./db";
import { isAdmin } from "./admin";
import { listableMeetingSql, readableTranscriptSql, type MeetingViewer } from "./authz";
import type { AgendaAttendee, AgendaItem } from "./calendar/agenda-items";
import { ciphersOfMeetings, readerOf } from "./content";
import { loadNote, readMeetingAs } from "./meetings";
import { namesMatch, plainWords } from "./person-names";

export { namesMatch };

export type BriefCandidate = { id: string; title: string; startedAt: string; ownerEmail: string; speakers: string[] };

export type BriefMatch = { candidate: BriefCandidate; speakerPeople: string[]; ownerPeople: string[]; sameTitle: boolean };

export type BriefMeeting = { id: string; title: string; startedAt: string; summary: string; people: string[] };

export type AgendaBrief = { people: string[]; last: BriefMeeting | null };

const BRIEF_LOOKBACK_DAYS = 120;
const BRIEF_CANDIDATES = 300;
const BRIEF_SPEAKERS_PER_MEETING = 60;
const BRIEF_EVENTS = 8;
const BRIEF_SUMMARY_CHARS = 280;
const GENERIC_TITLES = new Set(["", "sem titulo", "nova gravacao", "reuniao", "meeting", "call"]);

export function sameMeetingTitle(left: string, right: string): boolean {
  const a = plainWords(left);
  return !GENERIC_TITLES.has(a) && a === plainWords(right);
}

export function rankBriefMatches(item: Pick<AgendaItem, "title" | "startsAt"> & { attendees: AgendaAttendee[] }, candidates: BriefCandidate[]): BriefMatch[] {
  const start = Date.parse(item.startsAt);
  const matches: BriefMatch[] = [];
  for (const candidate of candidates) {
    if (Number.isFinite(start) && Date.parse(candidate.startedAt) >= start) continue;
    const speakerPeople = item.attendees.filter((attendee) => candidate.speakers.some((speaker) => namesMatch(speaker, attendee.name))).map((attendee) => attendee.name);
    const ownerPeople = item.attendees.filter((attendee) => attendee.email === candidate.ownerEmail.toLowerCase()).map((attendee) => attendee.name);
    const sameTitle = sameMeetingTitle(item.title, candidate.title);
    if (speakerPeople.length === 0 && ownerPeople.length === 0 && !sameTitle) continue;
    matches.push({ candidate, speakerPeople, ownerPeople, sameTitle });
  }
  return matches.sort((left, right) => right.candidate.startedAt.localeCompare(left.candidate.startedAt));
}

export async function loadBriefCandidates(db: Db, viewer: MeetingViewer): Promise<BriefCandidate[]> {
  const result = await db.query<{ id: string; title: string; started_at: Date; owner_email: string; speakers: string[]; content_key: string | null }>(
    `SELECT m.id, m.title, m.started_at, u.email AS owner_email, m.content_key,
            CASE WHEN ${readableTranscriptSql("$1")}
              THEN ARRAY(SELECT DISTINCT tl.speaker FROM transcript_lines tl WHERE tl.meeting_id = m.id AND tl.speaker <> '' LIMIT $3)
              ELSE ARRAY[]::text[]
            END AS speakers
     FROM meetings m
     JOIN users u ON u.id = m.owner_id
     WHERE ${listableMeetingSql("$1", isAdmin(viewer.email))}
       AND m.state = 'ready'
       AND m.started_at > now() - make_interval(days => $2)
     ORDER BY m.started_at DESC, m.id DESC
     LIMIT $4`,
    [viewer.id, BRIEF_LOOKBACK_DAYS, BRIEF_SPEAKERS_PER_MEETING, BRIEF_CANDIDATES],
  );
  const ciphers = await ciphersOfMeetings(result.rows);
  return result.rows.map((row) => {
    const cipher = readerOf(ciphers, row.id);
    return {
      id: row.id,
      title: cipher.open(row.title),
      startedAt: row.started_at.toISOString(),
      ownerEmail: row.owner_email,
      speakers: (row.speakers ?? []).map((speaker) => cipher.open(speaker)),
    };
  });
}

function shortSummary(summary: string): string {
  const clean = summary.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
  return clean.length > BRIEF_SUMMARY_CHARS ? `${clean.slice(0, BRIEF_SUMMARY_CHARS - 1).trimEnd()}…` : clean;
}

async function confirmMatch(db: Db, viewer: MeetingViewer, match: BriefMatch): Promise<BriefMeeting | null> {
  const readable = await readMeetingAs(db, match.candidate.id, viewer);
  if (!readable || readable.access.inTrash || readable.meeting.state !== "ready") return null;
  const people = [...new Set(readable.access.canReadTranscript ? [...match.speakerPeople, ...match.ownerPeople] : match.ownerPeople)];
  if (people.length === 0 && !match.sameTitle) return null;
  const note = await loadNote(db, readable.meeting.id);
  return {
    id: readable.meeting.id,
    title: readable.meeting.title,
    startedAt: readable.meeting.startedAt.toISOString(),
    summary: note.generated?.summary ? shortSummary(note.generated.summary) : "",
    people,
  };
}

export async function buildAgendaBriefs(db: Db, viewer: MeetingViewer, items: AgendaItem[]): Promise<Record<string, AgendaBrief>> {
  const upcoming = items.filter((item) => item.moment !== "past").slice(0, BRIEF_EVENTS);
  if (upcoming.length === 0) return {};
  const candidates = await loadBriefCandidates(db, viewer);
  const briefs: Record<string, AgendaBrief> = {};
  for (const item of upcoming) {
    let last: BriefMeeting | null = null;
    for (const match of rankBriefMatches(item, candidates).slice(0, 5)) {
      last = await confirmMatch(db, viewer, match);
      if (last) break;
    }
    briefs[item.id] = { people: item.attendees.map((attendee) => attendee.name), last };
  }
  return briefs;
}
