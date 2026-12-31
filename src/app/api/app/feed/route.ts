import { isAdmin } from "@/lib/admin";
import { toAppMeetingItem } from "@/lib/app-views";
import { rowAccessesOf } from "@/lib/meeting-row-access";
import { primaryPublicUrl } from "@/lib/config";
import { badRequest, notFound } from "@/lib/errors";
import { loadFolderForViewer } from "@/lib/folders";
import { greeting } from "@/lib/format";
import { appTokenRoute, isUuid, json } from "@/lib/http";
import { firstNameOf } from "@/lib/identity";
import { encodeMeetingCursor, parseMeetingCursor } from "@/lib/meeting-cursor";
import { weekSummary } from "@/lib/meeting-list-view";
import { listMeetingsForViewer, type MeetingListFilters, type MeetingListScope } from "@/lib/meetings";
import { loadPersonalFolder } from "@/lib/personal-folders";
import { rememberFolderVisit } from "@/lib/recent-folders";

export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const WEEK_MEETINGS = 200;
const VIEWS = ["all", "mine", "shared", "trash"] as const;
const HEADINGS = { mine: "Minhas notas", shared: "Compartilhadas comigo", trash: "Lixeira" } as const;

type View = (typeof VIEWS)[number];

function readLimit(raw: string | null): number {
  if (raw === null || raw.trim() === "") return DEFAULT_LIMIT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) throw badRequest("O limite precisa ser um número inteiro a partir de 1.");
  return Math.min(parsed, MAX_LIMIT);
}

function readView(raw: string | null): View {
  if (raw === null || raw === "") return "all";
  const view = VIEWS.find((candidate) => candidate === raw);
  if (!view) throw badRequest("Escolha a lista: all, mine, shared ou trash.");
  return view;
}

export const GET = appTokenRoute(async ({ request, user, pool }) => {
  const searchParams = new URL(request.url).searchParams;
  const limit = readLimit(searchParams.get("limit"));
  const view = readView(searchParams.get("view"));
  const query = (searchParams.get("q") ?? "").trim();
  const rawFolderId = searchParams.get("folderId");
  const rawPersonalFolderId = searchParams.get("personalFolderId");
  const rawCursor = searchParams.get("cursor");
  const filters: MeetingListFilters = {};
  if (rawCursor) {
    const cursor = parseMeetingCursor(rawCursor);
    if (!cursor) throw badRequest("O cursor não é válido. Use o nextCursor da resposta anterior.", "bad-cursor");
    filters.before = cursor;
  }
  let scope: MeetingListScope = { kind: view };
  let heading: string = view === "all" ? `${greeting()}, ${firstNameOf(user.name)}` : HEADINGS[view];
  if (rawFolderId) {
    const folder = isUuid(rawFolderId) ? await loadFolderForViewer(pool, rawFolderId, user.id, isAdmin(user.email)) : null;
    if (!folder) throw notFound("Não encontrei esse time entre os que você vê.");
    scope = { kind: "folder", folderId: folder.id };
    heading = folder.name;
    if (!rawCursor) await rememberFolderVisit(pool, user.id, folder.id);
  } else if (rawPersonalFolderId) {
    const folder = isUuid(rawPersonalFolderId) ? await loadPersonalFolder(pool, rawPersonalFolderId, user.id) : null;
    if (!folder) throw notFound("Não encontrei essa pasta.");
    scope = { kind: "personal-folder", folderId: folder.id };
    heading = folder.name;
  }
  const now = new Date();
  const viewer = { id: user.id, email: user.email };
  const found = await listMeetingsForViewer(pool, viewer, scope, query, limit + 1, filters);
  const page = found.slice(0, limit);
  const last = page[page.length - 1];
  const showsWeek = (scope.kind === "all" || scope.kind === "mine" || scope.kind === "shared") && !query;
  const week = showsWeek
    ? weekSummary(await listMeetingsForViewer(pool, viewer, scope, "", WEEK_MEETINGS, { since: new Date(now.getTime() - WEEK_MS) }), user.id, now)
    : null;
  const baseUrl = primaryPublicUrl(request);
  const accesses = await rowAccessesOf(pool, page, viewer);
  return json({
    heading,
    weekSummary: week,
    meetings: page.map((item) => toAppMeetingItem(item, user.id, baseUrl, now, accesses)),
    nextCursor: found.length > limit && last ? encodeMeetingCursor({ startedAtMicros: last.startedAtMicros, id: last.id }) : null,
  });
});
