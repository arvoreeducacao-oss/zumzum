import type { MeetingViewer } from "./authz";
import type { Db } from "./db";
import { withoutViewer } from "./faces";
import { clockTime, dayKey, dayLabel, durationLabel, relativeDayPrefix, shortDayLabel } from "./format";
import { meetingAccess } from "./meeting-access";
import { viewerSharesItem } from "./meeting-list-view";
import { rowAccessesOf } from "./meeting-row-access";
import { listMeetingMatchesForViewer, type MeetingListItem, type MeetingListResult } from "./meetings";
import { opensOnlyWithKey, type PhonePerson, type PhoneRow, type PhoneRowStatus } from "./phone-row";
import { sealedTitle } from "./sealed-view";
import { summaryFailureCopy } from "./summary-failure";
import { summaryNowCopy, summaryProgress } from "./summary-progress";
import { doneTaskIdsOf, taskBelongsTo } from "./tasks";
import { pendingWebRecordings } from "./web-sealed-parts";

export type PhoneRowViewer = MeetingViewer & { name: string };

export const WAITING_FOR_COMPUTER = "Esperando o computador";

const MOST_MEETINGS = 500;

function statusOf(item: MeetingListItem, waitsForComputer: boolean): PhoneRowStatus | null {
  if (item.state === "recording") return { kind: "recording", tone: "rec", text: "Gravando agora" };
  if (waitsForComputer) return { kind: "waiting", tone: "warn", text: WAITING_FOR_COMPUTER };
  if (item.state === "summarizing") return { kind: "writing", tone: "info", text: summaryNowCopy(summaryProgress(item)).title };
  if (item.state === "summary-failed") return { kind: "failed", tone: "bad", text: summaryFailureCopy({ summaryError: item.summaryError, source: item.source, pendingChunks: null }).short };
  return null;
}

function peopleOf(item: MeetingListItem): PhonePerson[] {
  const others = withoutViewer(item.participants);
  return (others.length > 0 ? others : item.participants).map(({ name, initials, photoUrl, isViewer }) => ({ name, initials, photoUrl, isViewer }));
}

export async function phoneRowsOf(db: Db, listed: Pick<MeetingListResult, "items" | "tasks">, viewer: PhoneRowViewer, now: Date): Promise<PhoneRow[]> {
  const ids = listed.items.map((item) => item.id);
  const [done, waiting, accesses] = await Promise.all([doneTaskIdsOf(db, viewer.id, ids), pendingWebRecordings(db, viewer.id, ids), rowAccessesOf(db, listed.items, viewer)]);
  return listed.items.map((item) => {
    const doneTaskIds = done.get(item.id) ?? [];
    const isOwner = item.ownerId === viewer.id;
    const { kind, label } = accesses.get(item.id) ?? meetingAccess(item.visibility, item.folderName);
    return {
      id: item.id,
      title: item.sealed ? sealedTitle(item.startedAt) : item.title || "Sem título",
      sealed: item.sealed,
      day: { key: dayKey(item.startedAt), label: relativeDayPrefix(item.startedAt, now) ?? dayLabel(item.startedAt, now) },
      time: clockTime(item.startedAt),
      shortDay: shortDayLabel(item.startedAt, now),
      duration: item.seconds > 0 ? durationLabel(item.seconds) : "",
      people: peopleOf(item),
      status: statusOf(item, waiting.has(item.id)),
      summary: item.sealed ? "" : item.summary,
      openTasks: item.sealed ? 0 : (listed.tasks.get(item.id) ?? []).filter((task) => taskBelongsTo(task, viewer.name, isOwner) && !doneTaskIds.includes(task.id)).length,
      doneTaskIds,
      isOwner,
      isMine: isOwner || item.recorded,
      canShare: viewerSharesItem(item, viewer.id),
      audience: { kind, label },
    };
  });
}

export async function everyPhoneRow(db: Db, viewer: PhoneRowViewer, now: Date): Promise<PhoneRow[]> {
  const latest = await listMeetingMatchesForViewer(db, viewer, { kind: "all" }, "", MOST_MEETINGS);
  if (latest.items.length < MOST_MEETINGS) return phoneRowsOf(db, latest, viewer, now);
  const lists = [latest, ...(await Promise.all([listMeetingMatchesForViewer(db, viewer, { kind: "mine" }), listMeetingMatchesForViewer(db, viewer, { kind: "shared" })]))];
  const items = [...new Map(lists.flatMap((list) => list.items).map((item) => [item.id, item])).values()];
  items.sort((left, right) => right.startedAtMicros - left.startedAtMicros);
  return phoneRowsOf(db, { items, tasks: new Map(lists.flatMap((list) => [...list.tasks])) }, viewer, now);
}

export async function countSealedForPhone(db: Db, viewer: PhoneRowViewer, now: Date): Promise<number | null> {
  const listed = await listMeetingMatchesForViewer(db, viewer, { kind: "all" }, "", MOST_MEETINGS);
  if (listed.items.length >= MOST_MEETINGS) return null;
  return (await phoneRowsOf(db, listed, viewer, now)).filter(opensOnlyWithKey).length;
}
