import { canSeeUsage, isAdmin } from "@/lib/admin";
import { appTokenRoute, json } from "@/lib/http";
import { initialsOf } from "@/lib/identity";
import { loadSidebar } from "@/lib/meetings";
import { listPersonalFolders } from "@/lib/personal-folders";
import { listMyTasks } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(async ({ user, pool }) => {
  const viewer = { id: user.id, email: user.email };
  const [sidebar, taskGroups, personalFolders] = await Promise.all([
    loadSidebar(pool, viewer),
    listMyTasks(pool, { ...viewer, name: user.name }),
    listPersonalFolders(pool, viewer),
  ]);
  const openTasks = taskGroups.reduce((total, group) => total + group.tasks.filter((task) => !task.done).length, 0);
  return json({
    me: { name: user.name, email: user.email, initials: initialsOf(user.name), avatarUrl: user.avatarUrl, isAdmin: isAdmin(user.email), canSeeUsage: canSeeUsage(user.email) },
    mineCount: sidebar.mineCount,
    sharedCount: sidebar.sharedCount,
    openTasks,
    folders: sidebar.folders,
    featuredFolderIds: sidebar.featuredFolderIds,
    personalFolders,
  });
});
