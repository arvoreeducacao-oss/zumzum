export type NearbyMeeting = { id: string; title: string; startsAt: string; endsAt: string };

const RECORDS_BEFORE_MS = 10 * 60 * 1000;
const RECORDING_HERE_KEY = "zumzum:recording-here";

export function isHappening(meeting: NearbyMeeting, now: number): boolean {
  return now >= Date.parse(meeting.startsAt) - RECORDS_BEFORE_MS && now < Date.parse(meeting.endsAt);
}

export function readRecordingHere(): string | null {
  try {
    return localStorage.getItem(RECORDING_HERE_KEY);
  } catch {
    return null;
  }
}

export function writeRecordingHere(meetingId: string): void {
  try {
    localStorage.setItem(RECORDING_HERE_KEY, meetingId);
  } catch {}
}

export function messageParts(message: string): { title: string; detail: string | null } {
  const end = message.indexOf(". ");
  return end < 0 ? { title: message.replace(/\.$/, ""), detail: null } : { title: message.slice(0, end), detail: message.slice(end + 2) };
}
