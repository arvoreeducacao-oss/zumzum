import type { Db } from "./db";
import { isAdmin } from "./admin";
import { badRequest, forbidden, notFound } from "./errors";
import { isActiveFolderMember, canSeeFolder } from "./meetings";

export type GlossaryTerm = { id: string; term: string; note: string; createdAt: string };

export type GlossaryActor = { id: string; email: string };

export const GLOSSARY_LIMITS = { termChars: 60, noteChars: 200, termsPerTeam: 300, termsForNotes: 200, keyterms: 100 } as const;

const KEYTERM_MAX_CHARS = 49;
const KEYTERM_MAX_WORDS = 5;
const KEYTERM_FORBIDDEN = /[<>{}[\]\\]/;

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export async function listTeamGlossary(db: Db, folderId: string, viewer: GlossaryActor): Promise<GlossaryTerm[]> {
  if (!(await canSeeFolder(db, folderId, viewer.id, isAdmin(viewer.email)))) throw notFound("Não encontrei esse time.");
  const result = await db.query<{ id: string; term: string; note: string; created_at: Date }>(
    "SELECT id, term, note, created_at FROM glossary_terms WHERE folder_id = $1 AND removed_at IS NULL ORDER BY lower(term)",
    [folderId],
  );
  return result.rows.map((row) => ({ id: row.id, term: row.term, note: row.note, createdAt: row.created_at.toISOString() }));
}

async function requireEditor(db: Db, folderId: string, actor: GlossaryActor): Promise<void> {
  if (await isActiveFolderMember(db, folderId, actor.id)) return;
  if (isAdmin(actor.email) && (await canSeeFolder(db, folderId, actor.id, true))) return;
  if (await canSeeFolder(db, folderId, actor.id, false)) throw forbidden("Só quem está no time muda o glossário.");
  throw notFound("Não encontrei esse time.");
}

export async function addGlossaryTerm(db: Db, folderId: string, actor: GlossaryActor, input: { term: unknown; note: unknown }): Promise<GlossaryTerm> {
  await requireEditor(db, folderId, actor);
  const term = clean(input.term, GLOSSARY_LIMITS.termChars + 1);
  const note = clean(input.note, GLOSSARY_LIMITS.noteChars + 1);
  if (!term) throw badRequest("Escreva o termo.");
  if (term.length > GLOSSARY_LIMITS.termChars) throw badRequest(`O termo aceita até ${GLOSSARY_LIMITS.termChars} caracteres.`);
  if (note.length > GLOSSARY_LIMITS.noteChars) throw badRequest(`A explicação aceita até ${GLOSSARY_LIMITS.noteChars} caracteres.`);
  const count = await db.query<{ total: number }>("SELECT count(*)::int AS total FROM glossary_terms WHERE folder_id = $1 AND removed_at IS NULL", [folderId]);
  if ((count.rows[0]?.total ?? 0) >= GLOSSARY_LIMITS.termsPerTeam) throw badRequest(`O glossário do time aceita até ${GLOSSARY_LIMITS.termsPerTeam} termos.`);
  const inserted = await db.query<{ id: string; created_at: Date }>(
    `INSERT INTO glossary_terms (folder_id, term, note, created_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (folder_id, lower(term)) WHERE removed_at IS NULL DO NOTHING
     RETURNING id, created_at`,
    [folderId, term, note, actor.id],
  );
  const row = inserted.rows[0];
  if (!row) throw badRequest("Esse termo já está no glossário.");
  return { id: row.id, term, note, createdAt: row.created_at.toISOString() };
}

export async function removeGlossaryTerm(db: Db, folderId: string, termId: string, actor: GlossaryActor): Promise<void> {
  await requireEditor(db, folderId, actor);
  const result = await db.query("UPDATE glossary_terms SET removed_at = now() WHERE id = $1 AND folder_id = $2 AND removed_at IS NULL", [termId, folderId]);
  if ((result.rowCount ?? 0) === 0) throw notFound("Esse termo não está mais no glossário.");
}

export async function glossaryForUser(db: Db, userId: string, limit: number = GLOSSARY_LIMITS.termsForNotes): Promise<{ term: string; note: string }[]> {
  const result = await db.query<{ term: string; note: string }>(
    `SELECT DISTINCT ON (lower(g.term)) g.term, g.note
     FROM glossary_terms g
     JOIN folders f ON f.id = g.folder_id AND f.deleted_at IS NULL
     JOIN folder_members fm ON fm.folder_id = g.folder_id AND fm.user_id = $1 AND fm.removed_at IS NULL
     WHERE g.removed_at IS NULL
     ORDER BY lower(g.term), g.created_at
     LIMIT $2`,
    [userId, limit],
  );
  return result.rows;
}

export function toKeyterms(terms: { term: string }[], limit: number = GLOSSARY_LIMITS.keyterms): string[] {
  const seen = new Set<string>();
  const keyterms: string[] = [];
  for (const { term } of terms) {
    const value = term.replace(/\s+/g, " ").trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key) || value.length > KEYTERM_MAX_CHARS || KEYTERM_FORBIDDEN.test(value) || value.split(" ").length > KEYTERM_MAX_WORDS) continue;
    seen.add(key);
    keyterms.push(value);
    if (keyterms.length >= limit) break;
  }
  return keyterms;
}

export function keytermsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.ELEVENLABS_KEYTERMS?.trim() === "1";
}
