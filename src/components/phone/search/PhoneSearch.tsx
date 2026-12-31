import { getPool } from "@/lib/db";
import { dayKey } from "@/lib/format";
import { loadSidebar, type SidebarFolder } from "@/lib/meetings";
import { listPersonalFolders } from "@/lib/personal-folders";
import { everyPhoneRow } from "@/lib/phone-rows";
import type { User } from "@/lib/users";
import { SearchScreen } from "./SearchScreen";
import type { Shelf } from "./SearchShelves";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function shelfOf(folder: SidebarFolder): Shelf {
  return { id: folder.id, name: folder.name, count: folder.meetingCount };
}

export async function PhoneSearch({ user }: { user: User }) {
  const pool = getPool();
  const viewer = { id: user.id, email: user.email, name: user.name };
  const now = new Date();
  const [rows, sidebar, folders] = await Promise.all([everyPhoneRow(pool, viewer, now), loadSidebar(pool, viewer), listPersonalFolders(pool, viewer)]);
  const first = sidebar.featuredFolderIds.flatMap((id) => sidebar.folders.filter((folder) => folder.id === id));
  const others = sidebar.folders.filter((folder) => !sidebar.featuredFolderIds.includes(folder.id));
  const weekAgo = dayKey(new Date(now.getTime() - WEEK_MS).toISOString());
  return (
    <SearchScreen
      rows={rows}
      viewer={{ name: user.name, email: user.email }}
      folders={folders.map((folder) => ({ id: folder.id, name: folder.name, count: folder.meetingCount }))}
      teams={{ first: first.map(shelfOf), others: others.map(shelfOf) }}
      asksAboutWeek={rows.some((row) => !row.sealed && row.day.key > weekAgo)}
    />
  );
}
