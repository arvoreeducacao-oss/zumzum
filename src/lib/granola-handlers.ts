import type { Pool } from "pg";
import { badRequest, HttpError } from "./errors";
import { granolaSealKey, GranolaRefusal } from "./granola/auth";
import {
  copyGranolaInBackground,
  countGranolaCopies,
  loadGranolaImport,
  pauseGranolaCopy,
  removeGranolaCopies,
  resumeGranolaCopy,
  startGranolaCopy,
  type GranolaPreview,
} from "./granola/imports";
import { granolaHomeNotice, granolaPlanWarning, granolaRange } from "./granola/labels";
import { granolaDeps, previewFor, requireGranolaImport } from "./granola/service";
import { json, readJsonBody, type AppRouteInput } from "./http";
import { dismissGranolaNotice, hasDismissedGranolaNotice } from "./preferences";

type NoParams = Record<string, string>;

const MAX_FOLDERS = 500;

async function granolaState(pool: Pool, userId: string) {
  const current = await loadGranolaImport(pool, userId);
  const counts = current?.state === "done" ? await countGranolaCopies(pool, userId) : null;
  return { import: current, counts };
}

async function readPreview(pool: Pool, userId: string): Promise<GranolaPreview> {
  try {
    return await previewFor(pool, userId, granolaDeps());
  } catch (error) {
    if (!(error instanceof GranolaRefusal)) throw error;
    if (error.kind === "revoked") throw new HttpError(409, "granola-not-connected", "O Granola pediu o login de novo. Entre no Granola para continuar.");
    throw new HttpError(502, "granola-offline", "O Granola não respondeu. Tente de novo em alguns minutos.");
  }
}

export async function granolaStatus({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  return json(await granolaState(pool, user.id));
}

export async function granolaStatusForApp({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  const available = granolaSealKey() !== null;
  const [state, dismissed] = await Promise.all([granolaState(pool, user.id), available ? hasDismissedGranolaNotice(pool, user.id) : true]);
  const notice = available && !dismissed ? granolaHomeNotice(state.import) : null;
  return json({ ...state, available, notice });
}

export async function granolaPreview({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  return json(await readPreview(pool, user.id));
}

export async function granolaPreviewForApp({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  const preview = await readPreview(pool, user.id);
  return json({
    ...preview,
    range: granolaRange(preview.oldest, preview.newest, preview.freePlan),
    planWarning: granolaPlanWarning(preview.freePlan, preview.transcripts),
  });
}

export async function granolaCopy({ request, user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  const deps = granolaDeps();
  const body = await readJsonBody(request);
  const folderIds = Array.isArray(body.folderIds)
    ? [...new Set(body.folderIds.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 100))].slice(0, MAX_FOLDERS)
    : [];
  const includeUnfiled = body.includeUnfiled === true;
  const includeTemplates = body.includeTemplates === true;
  if (folderIds.length === 0 && !includeUnfiled && !includeTemplates) throw badRequest("Marque pelo menos uma pasta para trazer.");
  await requireGranolaImport(pool, user.id);
  const started = await startGranolaCopy(pool, user.id, { folderIds, includeUnfiled, includeTemplates });
  if (!started) throw badRequest("Entre no Granola de novo para trazer as reuniões.", "granola-not-connected");
  copyGranolaInBackground(pool, user.id, deps);
  return json({ ok: true }, { status: 202 });
}

export async function granolaStop({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  await pauseGranolaCopy(pool, user.id);
  return json({ ok: true });
}

export async function granolaContinue({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  const deps = granolaDeps();
  if (!(await resumeGranolaCopy(pool, user.id))) throw badRequest("Entre no Granola de novo para continuar.", "granola-not-connected");
  copyGranolaInBackground(pool, user.id, deps);
  return json({ ok: true }, { status: 202 });
}

export async function granolaRemove({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  const current = await loadGranolaImport(pool, user.id);
  if (current?.state === "copying") throw new HttpError(409, "granola-copying", "Pare a cópia antes de apagar o que veio.");
  return json(await removeGranolaCopies(pool, user.id));
}

export async function granolaDismissNotice({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  await dismissGranolaNotice(pool, user.id);
  return json({ ok: true });
}
