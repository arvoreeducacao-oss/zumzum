import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFolder, loadFolderForViewer } from "@/lib/folders";
import { createMeeting, loadSidebar, moveMeetingToTrash, setMeetingSharing } from "@/lib/meetings";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

describe.skipIf(!hasTestDatabase)("team page meeting count", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let teamId: string;
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "admin@exemplo.com";
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    teamId = await createFolder(database.pool, lia.id, "Produto");
    const shared = await createMeeting(database.pool, { ownerId: lia.id, title: "Planejamento", source: "captions" });
    const trashed = await createMeeting(database.pool, { ownerId: lia.id, title: "Daily", source: "captions" });
    const byLink = await createMeeting(database.pool, { ownerId: lia.id, title: "Entrevista", source: "captions" });
    await setMeetingSharing(database.pool, shared, { visibility: "folder", folderId: teamId, shareTranscript: true });
    await setMeetingSharing(database.pool, trashed, { visibility: "folder", folderId: teamId, shareTranscript: true });
    await setMeetingSharing(database.pool, byLink, { visibility: "link", folderId: null, shareTranscript: false });
    await moveMeetingToTrash(database.pool, trashed);
  });

  afterAll(async () => {
    process.env = previousEnv;
    await database.drop();
  });

  it("counts the meetings shared with the team and leaves out the trash", async () => {
    const team = await loadFolderForViewer(database.pool, teamId, lia.id);
    expect(team?.meetingCount).toBe(1);
  });

  it("matches the number the sidebar shows for the same team", async () => {
    const team = await loadFolderForViewer(database.pool, teamId, lia.id);
    const sidebar = await loadSidebar(database.pool, lia);
    expect(sidebar.folders.find((folder) => folder.id === teamId)?.meetingCount).toBe(team?.meetingCount);
  });
});
