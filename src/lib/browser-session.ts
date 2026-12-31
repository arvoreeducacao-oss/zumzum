import { BROWSER_HEADER, BROWSER_UNLINKED } from "./browser-header";
import { createLinkRequest, forgetLinkRequest, LinkRefused, linkCode, linkOffer, openLinkDelivery, type LinkRequest } from "./browser-link";
import { loadVault, saveVault, wipeVault, type VaultEntry } from "./browser-vault";
import { api, ApiError, type ApiInit } from "./client-api";
import { openHeadPreview, openHeadTitle, openMeeting, TeamKeyRing, type Holder, type MeetingOutcome, type SealedHead, type SealedMeeting, type SealedPreview, type TeamForKeys } from "./sealed-open";
import { fromBase64Url, loadSodium, toBase64Url, type OwnerKey, type SodiumApi } from "./web-seal";

const MAX_HEADS_PER_CALL = 100;
export const MAX_PREVIEWS_PER_CALL = 30;

type LinkView = {
  id: string;
  mine: boolean;
  ephemeralPublic: string;
  approverNonce: string | null;
  requesterNonce: string | null;
  approved: boolean;
  attemptsLeft: number;
  expiresAt: string;
};

export type PendingLink = { request: LinkRequest; id: string; browserId: string; token: string; expiresAt: string };

export type LinkStep = { kind: "waiting" } | { kind: "code"; code: string; attemptsLeft: number } | { kind: "linked" } | { kind: "gone" };

export type BrowserKeys = { sodium: SodiumApi; holder: Holder; ring: TeamKeyRing; token: string; browserId: string };

export class BrowserUnlinked extends Error {
  constructor() {
    super("Este navegador não está mais ligado.");
    this.name = "BrowserUnlinked";
  }
}

export async function browserApi<Result>(path: string, token: string, init: ApiInit = {}): Promise<Result> {
  try {
    return await api<Result>(path, { ...init, headers: { ...init.headers, [BROWSER_HEADER]: token } });
  } catch (error) {
    if (error instanceof ApiError && error.code === BROWSER_UNLINKED) {
      await wipeVault();
      throw new BrowserUnlinked();
    }
    throw error;
  }
}

export async function askToLink(sodium: SodiumApi, label: string): Promise<PendingLink> {
  const request = createLinkRequest(sodium);
  const offer = await linkOffer(sodium, request, label);
  const started = await api<{ link: LinkView; browser: { id: string; token: string } }>("/api/web/keys/links", { body: offer });
  if (!started.link.mine || started.link.ephemeralPublic !== offer.ephemeralPublic) {
    forgetLinkRequest(sodium, request);
    throw new LinkRefused("O servidor devolveu outro pedido. Tente de novo.");
  }
  return { request, id: started.link.id, browserId: started.browser.id, token: started.browser.token, expiresAt: started.link.expiresAt };
}

async function receiveKey(sodium: SodiumApi, pending: PendingLink, email: string): Promise<void> {
  const delivery = await browserApi<{ sealed: string; signature: string }>(`/api/web/keys/links/${pending.id}/claim`, pending.token, { method: "POST" });
  const { key } = await api<{ key: Omit<OwnerKey, "email"> }>("/api/web/keys");
  const account: OwnerKey = { ...key, email };
  let secret: Uint8Array | null = null;
  try {
    secret = openLinkDelivery(sodium, { request: pending.request, requestId: pending.id, account, sealed: delivery.sealed, signature: delivery.signature });
    await saveVault({ email, keyVersion: key.version, browserId: pending.browserId, identitySecret: secret, browserToken: pending.token });
  } catch (error) {
    await api(`/api/web/browsers/${pending.browserId}`, { method: "DELETE" }).catch(() => null);
    throw error;
  } finally {
    if (secret) sodium.memzero(secret);
    forgetLinkRequest(sodium, pending.request);
  }
}

export async function followLink(sodium: SodiumApi, pending: PendingLink, email: string): Promise<LinkStep> {
  const { link } = await browserApi<{ link: LinkView | null }>("/api/web/keys/links", pending.token);
  if (!link || link.id !== pending.id || !link.mine) return { kind: "gone" };
  if (!link.approverNonce) return { kind: "waiting" };
  const code = await linkCode(pending.request.publicKey, pending.request.nonce, fromBase64Url(sodium, link.approverNonce));
  const nonce = toBase64Url(sodium, pending.request.nonce);
  if (link.requesterNonce === null) {
    await browserApi(`/api/web/keys/links/${pending.id}/reveal`, pending.token, { method: "PUT", body: { nonce } });
  } else if (link.requesterNonce !== nonce) {
    throw new LinkRefused("O pedido mudou no servidor. Peça de novo.");
  }
  if (!link.approved) return { kind: "code", code, attemptsLeft: link.attemptsLeft };
  await receiveKey(sodium, pending, email);
  return { kind: "linked" };
}

export async function cancelLinking(sodium: SodiumApi, pending: PendingLink): Promise<void> {
  forgetLinkRequest(sodium, pending.request);
  await browserApi(`/api/web/keys/links/${pending.id}`, pending.token, { method: "DELETE" }).catch(() => null);
}

export async function unlockBrowser(email: string): Promise<BrowserKeys | null> {
  const vault: VaultEntry | null = await loadVault(email);
  if (!vault) return null;
  const sodium = await loadSodium();
  const holder: Holder = { email: vault.email, keyVersion: vault.keyVersion, secret: vault.identitySecret };
  try {
    const { teams } = await browserApi<{ teams: TeamForKeys[] }>("/api/web/e2e/teams", vault.browserToken);
    return { sodium, holder, ring: new TeamKeyRing(sodium, teams, holder), token: vault.browserToken, browserId: vault.browserId };
  } catch (error) {
    sodium.memzero(holder.secret);
    throw error;
  }
}

export function lockBrowser(keys: BrowserKeys): void {
  keys.ring.forget();
  keys.sodium.memzero(keys.holder.secret);
}

export async function openTitles(keys: BrowserKeys, ids: string[]): Promise<Map<string, string | null>> {
  const titles = new Map<string, string | null>();
  for (let start = 0; start < ids.length; start += MAX_HEADS_PER_CALL) {
    const slice = ids.slice(start, start + MAX_HEADS_PER_CALL);
    const query = new URLSearchParams(slice.map((id) => ["ids", id]));
    const { meetings } = await browserApi<{ meetings: SealedHead[] }>(`/api/web/e2e/meetings?${query.toString()}`, keys.token);
    for (const id of slice) titles.set(id, null);
    for (const head of meetings) titles.set(head.id, await openHeadTitle(keys.sodium, head, keys.holder, keys.ring));
  }
  return titles;
}

export async function openPreviews(keys: BrowserKeys, ids: string[]): Promise<Map<string, SealedPreview | null>> {
  const slice = ids.slice(0, MAX_PREVIEWS_PER_CALL);
  const previews = new Map<string, SealedPreview | null>(slice.map((id) => [id, null]));
  if (slice.length === 0) return previews;
  const query = new URLSearchParams([...slice.map((id) => ["ids", id]), ["with", "tasks"], ["with", "summary"]]);
  const { meetings } = await browserApi<{ meetings: SealedHead[] }>(`/api/web/e2e/meetings?${query.toString()}`, keys.token);
  for (const head of meetings) previews.set(head.id, await openHeadPreview(keys.sodium, head, keys.holder, keys.ring));
  return previews;
}

export type OneOutcome = MeetingOutcome | { state: "key-waiting" };

async function refreshTeams(keys: BrowserKeys): Promise<void> {
  const { teams } = await browserApi<{ teams: TeamForKeys[] }>("/api/web/e2e/teams", keys.token);
  keys.ring.update(teams);
}

export async function openOne(keys: BrowserKeys, id: string, teamId: string | null = null): Promise<OneOutcome> {
  let meeting: SealedMeeting | null = null;
  try {
    ({ meeting } = await browserApi<{ meeting: SealedMeeting }>(`/api/web/e2e/meetings/${encodeURIComponent(id)}`, keys.token));
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
  }
  if (meeting) {
    const outcome = await openMeeting(keys.sodium, meeting, keys.holder, keys.ring);
    if (outcome.state !== "team-waiting") return outcome;
    await refreshTeams(keys);
    return openMeeting(keys.sodium, meeting, keys.holder, keys.ring);
  }
  if (teamId === null) return { state: "key-waiting" };
  await refreshTeams(keys);
  return { state: keys.ring.waitsFor(teamId) ? "team-waiting" : "key-waiting" };
}

export async function unlinkBrowser(id: string): Promise<void> {
  await api(`/api/web/browsers/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function forgetThisBrowser(email: string): Promise<void> {
  const vault = await loadVault(email).catch(() => null);
  await wipeVault().catch(() => null);
  if (vault) await unlinkBrowser(vault.browserId).catch(() => null);
}
