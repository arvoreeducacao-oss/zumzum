import type pg from "pg";
import { HttpError } from "@/lib/errors";
import { granolaSealKey } from "./auth";
import { buildGranolaPreview, clientForUser, type GranolaDeps, type GranolaPreview, type GranolaSnapshot, loadGranolaImport, readGranolaSnapshot } from "./imports";

export const GRANOLA_UNAVAILABLE = "A cópia do Granola ainda não foi ligada no ZumZum. Fale com o time de tecnologia.";

const SNAPSHOT_TTL_MILLISECONDS = 5 * 60_000;

type HeldSnapshot = { at: number; tokenSealed: string; snapshot: GranolaSnapshot };

type GlobalWithGranolaSnapshots = typeof globalThis & { aveiaGranolaSnapshots?: Map<string, HeldSnapshot> };

function heldSnapshots(): Map<string, HeldSnapshot> {
  const holder = globalThis as GlobalWithGranolaSnapshots;
  if (!holder.aveiaGranolaSnapshots) holder.aveiaGranolaSnapshots = new Map();
  return holder.aveiaGranolaSnapshots;
}

export function granolaDeps(): GranolaDeps {
  const sealKey = granolaSealKey();
  if (!sealKey) throw new HttpError(503, "granola-unavailable", GRANOLA_UNAVAILABLE);
  return { sealKey };
}

export async function previewFor(pool: pg.Pool, userId: string, deps: GranolaDeps, now = Date.now()): Promise<GranolaPreview> {
  const row = await pool.query<{ token_sealed: string | null }>("SELECT token_sealed FROM granola_imports WHERE user_id = $1", [userId]);
  const tokenSealed = row.rows[0]?.token_sealed;
  if (!tokenSealed) throw new HttpError(409, "granola-not-connected", "Entre no Granola de novo para ver o que dá para trazer.");
  const snapshots = heldSnapshots();
  const held = snapshots.get(userId);
  const fresh = held && held.tokenSealed === tokenSealed && now - held.at < SNAPSHOT_TTL_MILLISECONDS;
  const snapshot = fresh ? held.snapshot : await readGranolaSnapshot(clientForUser(pool, userId, tokenSealed, deps));
  if (!fresh) snapshots.set(userId, { at: now, tokenSealed, snapshot });
  return buildGranolaPreview(pool, userId, snapshot);
}

export async function requireGranolaImport(pool: pg.Pool, userId: string) {
  const current = await loadGranolaImport(pool, userId);
  if (!current) throw new HttpError(409, "granola-not-connected", "Entre no Granola primeiro.");
  return current;
}
