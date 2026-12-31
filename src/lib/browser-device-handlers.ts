import type { Pool } from "pg";
import {
  claimBrowserKey,
  dropPendingBrowser,
  findBrowser,
  listBrowsers,
  requireLinkedBrowser,
  requirePendingBrowser,
  startBrowserLink,
  unlinkBrowser,
  type BrowserDevice,
} from "./browser-devices";
import { currentLink, parseLinkInput, parseNonce, revealLink } from "./device-links";
import { requireEndToEnd } from "./e2e-keys";
import { getPool } from "./db";
import { HttpError, notFound } from "./errors";
import { assertSameOrigin, errorResponse, isUuid, json, readJsonBody, resolveAppUser, type AppRouteInput } from "./http";
import type { User } from "./users";

type RouteContext<Params> = { params: Promise<Params> };

export type BrowserRouteInput<Params> = AppRouteInput<Params> & { browser: BrowserDevice };

const NO_STORE = { "cache-control": "no-store" };

async function sessionInput<Params>(request: Request, context: RouteContext<Params>): Promise<{ user: User; pool: Pool; params: Params }> {
  const pool = getPool();
  const user = await resolveAppUser(request.headers, pool);
  if (!user) throw new HttpError(401, "unauthenticated", "Entre com o Google para continuar.");
  assertSameOrigin(request);
  requireEndToEnd(user);
  return { user, pool, params: await context.params };
}

function noStore(response: Response): Response {
  for (const [name, value] of Object.entries(NO_STORE)) response.headers.set(name, value);
  return response;
}

export function browserSessionRoute<Params = Record<string, string>>(handler: (input: AppRouteInput<Params>) => Promise<Response>) {
  return async (request: Request, context: RouteContext<Params>): Promise<Response> => {
    try {
      const { user, pool, params } = await sessionInput(request, context);
      return noStore(await handler({ request, user, pool, params }));
    } catch (error) {
      return noStore(errorResponse(error));
    }
  };
}

export function browserRoute<Params = Record<string, string>>(handler: (input: BrowserRouteInput<Params>) => Promise<Response>, stage: "pending" | "linked" = "linked") {
  return async (request: Request, context: RouteContext<Params>): Promise<Response> => {
    try {
      const { user, pool, params } = await sessionInput(request, context);
      const browser = stage === "linked" ? await requireLinkedBrowser(pool, user.id, request.headers) : await requirePendingBrowser(pool, user.id, request.headers);
      return noStore(await handler({ request, user, pool, params, browser }));
    } catch (error) {
      return noStore(errorResponse(error));
    }
  };
}

function linkId(params: { id: string }): string {
  if (!isUuid(params.id)) throw notFound("Esse pedido não está mais aberto. Peça de novo no navegador.");
  return params.id.toLowerCase();
}

export async function startLinkFromBrowser({ request, user, pool }: AppRouteInput<Record<string, string>>): Promise<Response> {
  const input = parseLinkInput(await readJsonBody(request));
  return json(await startBrowserLink(pool, user.id, input), { status: 201 });
}

export async function readBrowserLink({ user, pool, browser }: BrowserRouteInput<Record<string, string>>): Promise<Response> {
  return json({ link: await currentLink(pool, user.id, browser.id) });
}

export async function revealBrowserCode({ request, user, pool, browser, params }: BrowserRouteInput<{ id: string }>): Promise<Response> {
  const id = linkId(params);
  return json({ link: await revealLink(pool, user.id, browser.id, id, parseNonce(await readJsonBody(request))) });
}

export async function claimBrowserLink({ user, pool, browser, params }: BrowserRouteInput<{ id: string }>): Promise<Response> {
  return json(await claimBrowserKey(pool, user.id, browser, linkId(params)));
}

export async function cancelBrowserLink({ user, pool, browser, params }: BrowserRouteInput<{ id: string }>): Promise<Response> {
  await dropPendingBrowser(pool, user.id, browser, linkId(params));
  return json({ cancelled: true });
}

export async function readBrowsers({ request, user, pool }: AppRouteInput<Record<string, string>>): Promise<Response> {
  const current = await findBrowser(pool, user.id, request.headers);
  return json({ browsers: await listBrowsers(pool, user.id, current?.claimed ? current.id : null) });
}

export async function removeBrowser({ user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  if (!isUuid(params.id)) throw notFound("Esse navegador já foi desligado.");
  await unlinkBrowser(pool, user.id, params.id.toLowerCase());
  return json({ unlinked: true });
}
