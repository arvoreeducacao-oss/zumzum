import type { Db } from "./db";
import { isAdmin } from "./admin";
import { listableMeetingSql, type MeetingViewer } from "./authz";
import { HttpError, notFound } from "./errors";
import { loadNote, readMeetingAs } from "./meetings";
import type { GeneratedTask } from "./notes/schema";
import { summaryKeyHeldSql } from "./e2e-meetings";
import { isSealedMeeting } from "./sealed-guard";
import { taskBelongsTo } from "./task-owner";

export { taskBelongsTo };

export type TaskViewer = MeetingViewer & { name: string };

export type MyTask = GeneratedTask & { done: boolean };

export type MyTaskGroup = { meetingId: string; meetingTitle: string; startedAt: string; tasks: MyTask[] };

export type SealedTaskMeeting = { meetingId: string; startedAt: string; owned: boolean; doneTaskIds: string[] };

const MY_TASKS_LOOKBACK_DAYS = 90;
const MY_TASKS_MEETINGS = 100;
const TASK_ID_PATTERN = /^[0-9a-f]{16}$/;
export const SEALED_TASK_MARKS = 100;

export function isTaskId(value: unknown): value is string {
  return typeof value === "string" && TASK_ID_PATTERN.test(value);
}

export async function loadDoneTaskIds(db: Db, userId: string, meetingId: string): Promise<Set<string>> {
  const result = await db.query<{ task_id: string }>("SELECT task_id FROM task_marks WHERE user_id = $1 AND meeting_id = $2 AND done", [userId, meetingId]);
  return new Set(result.rows.map((row) => row.task_id));
}

export async function doneTaskIdsOf(db: Db, userId: string, meetingIds: string[]): Promise<Map<string, string[]>> {
  const done = new Map<string, string[]>();
  if (meetingIds.length === 0) return done;
  const marks = await db.query<{ meeting_id: string; task_id: string }>("SELECT meeting_id, task_id FROM task_marks WHERE user_id = $1 AND meeting_id = ANY($2::text[]) AND done ORDER BY task_id", [userId, meetingIds]);
  for (const mark of marks.rows) done.set(mark.meeting_id, [...(done.get(mark.meeting_id) ?? []), mark.task_id]);
  return done;
}

export async function markTask(db: Db, viewer: MeetingViewer, meetingId: string, taskId: string, done: boolean): Promise<void> {
  const readable = await readMeetingAs(db, meetingId, viewer);
  if (!readable || readable.access.inTrash) throw notFound();
  if (await isSealedMeeting(db, meetingId)) {
    const others = await db.query<{ count: string }>("SELECT count(*) AS count FROM task_marks WHERE user_id = $1 AND meeting_id = $2 AND task_id <> $3", [viewer.id, meetingId, taskId]);
    if (Number(others.rows[0]?.count ?? 0) >= SEALED_TASK_MARKS) throw new HttpError(409, "too-many-marks", "Esta reunião já tem tarefas marcadas demais.");
  } else {
    const note = await loadNote(db, meetingId);
    if (!(note.generated?.tasks ?? []).some((task) => task.id === taskId)) throw notFound("Essa tarefa não existe mais nesta nota.");
  }
  await db.query(
    `INSERT INTO task_marks (user_id, meeting_id, task_id, done, updated_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (user_id, meeting_id, task_id) DO UPDATE SET done = EXCLUDED.done, updated_at = now()`,
    [viewer.id, meetingId, taskId, done],
  );
}

export async function listMyTasks(db: Db, viewer: TaskViewer): Promise<MyTaskGroup[]> {
  const candidates = await db.query<{ id: string }>(
    `SELECT m.id
     FROM meetings m
     JOIN notes n ON n.meeting_id = m.id
     WHERE ${listableMeetingSql("$1", isAdmin(viewer.email))}
       AND m.state = 'ready'
       AND m.started_at > now() - make_interval(days => $2)
       AND NOT EXISTS (SELECT 1 FROM meeting_e2e x WHERE x.meeting_id = m.id)
       AND CASE jsonb_typeof(n.generated -> 'tasks')
             WHEN 'array' THEN jsonb_array_length(n.generated -> 'tasks') > 0
             ELSE COALESCE(n.generated ->> 'taskCount', '0') <> '0'
           END
     ORDER BY m.started_at DESC, m.id DESC
     LIMIT $3`,
    [viewer.id, MY_TASKS_LOOKBACK_DAYS, MY_TASKS_MEETINGS],
  );
  const groups: MyTaskGroup[] = [];
  for (const { id } of candidates.rows) {
    const readable = await readMeetingAs(db, id, viewer);
    if (!readable || readable.access.inTrash) continue;
    const viewerIsOwner = readable.access.role === "owner";
    const note = await loadNote(db, id);
    const mine = (note.generated?.tasks ?? []).filter((task) => taskBelongsTo(task, viewer.name, viewerIsOwner));
    if (mine.length === 0) continue;
    const done = await loadDoneTaskIds(db, viewer.id, id);
    groups.push({
      meetingId: id,
      meetingTitle: readable.meeting.title,
      startedAt: readable.meeting.startedAt.toISOString(),
      tasks: mine.map((task) => ({ ...task, done: done.has(task.id) })),
    });
  }
  return groups;
}

export async function listSealedTaskMeetings(db: Db, viewer: TaskViewer): Promise<SealedTaskMeeting[]> {
  const candidates = await db.query<{ id: string; started_at: Date }>(
    `SELECT m.id, m.started_at
     FROM meetings m
     JOIN meeting_e2e e ON e.meeting_id = m.id
     WHERE ${listableMeetingSql("$1", isAdmin(viewer.email))}
       AND m.state = 'ready'
       AND m.started_at > now() - make_interval(days => $2)
       AND ${summaryKeyHeldSql("$1")}
     ORDER BY m.started_at DESC, m.id DESC
     LIMIT $3`,
    [viewer.id, MY_TASKS_LOOKBACK_DAYS, MY_TASKS_MEETINGS],
  );
  const meetings: SealedTaskMeeting[] = [];
  for (const row of candidates.rows) {
    const readable = await readMeetingAs(db, row.id, viewer);
    if (!readable?.access.canRead || readable.access.inTrash) continue;
    meetings.push({ meetingId: row.id, startedAt: row.started_at.toISOString(), owned: readable.access.role === "owner", doneTaskIds: [] });
  }
  if (meetings.length === 0) return meetings;
  const done = await doneTaskIdsOf(db, viewer.id, meetings.map((meeting) => meeting.meetingId));
  for (const meeting of meetings) meeting.doneTaskIds = done.get(meeting.meetingId) ?? [];
  return meetings;
}
