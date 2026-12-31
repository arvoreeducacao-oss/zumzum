import { primaryPublicUrl } from "@/lib/config";
import { badRequest } from "@/lib/errors";
import { extRoute, json } from "@/lib/http";
import { encodeMeetingCursor, parseMeetingCursor } from "@/lib/meeting-cursor";
import { listMeetingsForViewer, type MeetingListFilters } from "@/lib/meetings";

export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

function readLimit(raw: string | null): number {
  if (raw === null || raw.trim() === "") return DEFAULT_LIMIT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw badRequest("O limite precisa ser um número inteiro a partir de 1.");
  }
  return Math.min(parsed, MAX_LIMIT);
}

export const GET = extRoute(async ({ request, user, pool }) => {
  const searchParams = new URL(request.url).searchParams;
  const limit = readLimit(searchParams.get("limit"));
  const rawCursor = searchParams.get("cursor");
  const filters: MeetingListFilters = {};
  if (rawCursor) {
    const cursor = parseMeetingCursor(rawCursor);
    if (!cursor) throw badRequest("O cursor não é válido. Use o nextCursor da resposta anterior.", "bad-cursor");
    filters.before = cursor;
  }
  const baseUrl = primaryPublicUrl(request);
  const found = await listMeetingsForViewer(pool, { id: user.id, email: user.email }, { kind: "all" }, "", limit + 1, filters);
  const page = found.slice(0, limit);
  const last = page[page.length - 1];
  return json({
    meetings: page.map((item) => ({
      id: item.id,
      title: item.title || "Sem título",
      sealed: item.sealed,
      startedAt: new Date(item.startedAt).toISOString(),
      durationSeconds: item.seconds,
      owner: item.ownerName,
      mine: item.ownerId === user.id,
      state: item.state,
      summary: item.summary || null,
      url: `${baseUrl}/n/${item.id}`,
    })),
    nextCursor: found.length > limit && last ? encodeMeetingCursor({ startedAtMicros: last.startedAtMicros, id: last.id }) : null,
  });
}, "app");
