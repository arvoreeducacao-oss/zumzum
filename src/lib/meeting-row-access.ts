import type { MeetingViewer } from "./authz";
import type { Db } from "./db";
import { initialsOf } from "./faces";
import { teamAccessOf } from "./folders";
import { meetingAccess, type MeetingAccess } from "./meeting-access";
import { sharedWithLabel, sharePeopleOf } from "./meeting-shares";
import type { MeetingListItem } from "./meetings";

export async function rowAccessesOf(db: Db, items: MeetingListItem[], viewer: MeetingViewer): Promise<Map<string, MeetingAccess>> {
  const [teams, chosen] = await Promise.all([
    teamAccessOf(
      db,
      items.map((item) => (item.visibility === "folder" ? item.folderId : null)),
      viewer,
    ),
    sharePeopleOf(
      db,
      items.filter((item) => item.visibility === "people").map((item) => item.id),
    ),
  ]);
  const viewerEmail = viewer.email.toLowerCase();
  return new Map(
    items.map((item) => {
      const people = chosen.get(item.id) ?? [];
      const access = meetingAccess(item.visibility, item.folderName, item.folderId ? teams.get(item.folderId) : undefined, {
        label: sharedWithLabel(people),
        chosenBy: item.ownerId === viewer.id ? null : item.ownerName,
        people: people.map((person) => ({ name: person.name || person.email, initials: initialsOf(person.name || person.email), photoUrl: person.avatarUrl, isViewer: person.email === viewerEmail })),
      });
      return [item.id, access];
    }),
  );
}
