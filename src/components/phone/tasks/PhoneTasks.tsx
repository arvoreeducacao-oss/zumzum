import { getPool } from "@/lib/db";
import { endToEndFor } from "@/lib/e2e-keys";
import { shortDayLabel } from "@/lib/format";
import type { PhoneTaskGroup, SealedTaskSource } from "@/lib/phone-tasks";
import { sealedTitle } from "@/lib/sealed-view";
import { listMyTasks, listSealedTaskMeetings } from "@/lib/tasks";
import type { User } from "@/lib/users";
import { TasksScreen } from "./TasksScreen";

export async function PhoneTasks({ user }: { user: User }) {
  const pool = getPool();
  const viewer = { id: user.id, email: user.email, name: user.name };
  const now = new Date();
  const [open, sealed] = await Promise.all([listMyTasks(pool, viewer), endToEndFor(user) ? listSealedTaskMeetings(pool, viewer) : []]);
  const groups: PhoneTaskGroup[] = open.map(({ meetingId, meetingTitle, startedAt, tasks }) => ({
    meetingId,
    title: meetingTitle || "Sem título",
    startedAt,
    day: shortDayLabel(startedAt, now),
    tasks: tasks.map(({ id, text, kind, done }) => ({ id, text, kind: kind ?? null, done })),
  }));
  const sources: SealedTaskSource[] = sealed.map((meeting) => ({ ...meeting, title: sealedTitle(meeting.startedAt), day: shortDayLabel(meeting.startedAt, now) }));
  return <TasksScreen groups={groups} sealed={sources} viewerName={user.name} />;
}
