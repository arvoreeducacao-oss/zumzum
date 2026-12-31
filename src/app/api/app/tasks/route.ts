import { appTokenRoute, json } from "@/lib/http";
import { endToEndFor } from "@/lib/e2e-keys";
import { listMyTasks, listSealedTaskMeetings } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(async ({ user, pool }) => {
  const viewer = { id: user.id, email: user.email, name: user.name };
  const groups = await listMyTasks(pool, viewer);
  const sealed = endToEndFor(user) ? await listSealedTaskMeetings(pool, viewer) : [];
  return json({
    groups: groups.map((group) => ({
      meetingId: group.meetingId,
      meetingTitle: group.meetingTitle || "Sem título",
      startedAt: group.startedAt,
      tasks: group.tasks.map((task) => ({ id: task.id, text: task.text, owner: task.owner, kind: task.kind, done: task.done })),
    })),
    sealed,
  });
});
