import { forgetAccess } from "./calendar/agenda";
import { dropConnection, readConnection } from "./calendar/connections";
import { revokeGrant } from "./calendar/google";
import { unseal } from "./calendar/seal";
import { calendarSettings } from "./calendar/settings";
import { CAPTURE_LIMITS, KNOWN_APPS, loadCapturePreferences } from "./capture-preferences";
import { forbidden } from "./errors";
import { isUuid, json, readJsonBody, type AppRouteInput } from "./http";
import { isActiveFolderMember, loadSidebar } from "./meetings";
import { listDevices, setAvatar, setDefaultFolder } from "./users";

type NoParams = Record<string, string>;

export async function setDefaultTeam({ request, user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  const body = await readJsonBody(request);
  if (isUuid(body.defaultFolderId)) {
    if (!(await isActiveFolderMember(pool, body.defaultFolderId, user.id))) throw forbidden("Você não está nesse time.");
    await setDefaultFolder(pool, user.id, body.defaultFolderId);
  } else {
    await setDefaultFolder(pool, user.id, null);
  }
  return json({ ok: true });
}

export async function disconnectCalendar({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  const settings = calendarSettings();
  const connection = await readConnection(pool, user.id);
  if (connection && settings) {
    const refreshToken = unseal(connection.refreshTokenSealed, settings.sealKey);
    if (refreshToken) await revokeGrant(refreshToken);
  }
  await dropConnection(pool, user.id);
  await setAvatar(pool, user.id, null);
  forgetAccess(user.id);
  return json({ ok: true });
}

export async function loadAppSettings({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  const calendarAvailable = calendarSettings() !== null;
  const [capture, sidebar, connection, extensions] = await Promise.all([
    loadCapturePreferences(pool, user.id),
    loadSidebar(pool, { id: user.id, email: user.email }),
    calendarAvailable ? readConnection(pool, user.id) : null,
    listDevices(pool, user.id),
  ]);
  const teams = sidebar.folders.filter((folder) => folder.isMember).map((folder) => ({ id: folder.id, name: folder.name }));
  return json({
    capture,
    consentMessageChars: CAPTURE_LIMITS.consentMessageChars,
    knownApps: KNOWN_APPS,
    defaultTeamId: teams.some((team) => team.id === user.defaultFolderId) ? user.defaultFolderId : null,
    teams,
    calendar: { available: calendarAvailable, googleEmail: connection?.googleEmail ?? null, hasPhoto: user.avatarUrl !== null },
    extensionConnected: extensions.length > 0,
  });
}
