import { meetingCipher, openStoredBytes } from "./content";
import type { Db } from "./db";
import type { MeetingScreenshot } from "./screenshot-placement";

export type { MeetingScreenshot };

export type ScreenshotMime = "image/jpeg" | "image/png";

export type StoredScreenshot = { mime: ScreenshotMime; image: Uint8Array };

const SCREENSHOT_ID_PATTERN = /^[1-9][0-9]{0,17}$/;

export function isScreenshotId(id: string): boolean {
  return SCREENSHOT_ID_PATTERN.test(id);
}

export function screenshotMimeOf(image: Uint8Array): ScreenshotMime | null {
  if (image.length >= 3 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff) return "image/jpeg";
  if (image.length >= 8 && image[0] === 0x89 && image[1] === 0x50 && image[2] === 0x4e && image[3] === 0x47 && image[4] === 0x0d && image[5] === 0x0a && image[6] === 0x1a && image[7] === 0x0a) {
    return "image/png";
  }
  return null;
}

export async function countScreenshots(db: Db, meetingId: string): Promise<number> {
  const result = await db.query<{ total: number }>("SELECT count(*)::int AS total FROM meeting_screenshots WHERE meeting_id = $1", [meetingId]);
  return result.rows[0]?.total ?? 0;
}

const CONTEXT_MAX_CHARS = 200;

export function cleanScreenshotContext(value: string | null): string {
  return (value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, CONTEXT_MAX_CHARS);
}

export async function saveScreenshot(
  db: Db,
  input: { meetingId: string; at: Date; mime: ScreenshotMime; image: Uint8Array; app?: string; window?: string },
): Promise<{ id: string; duplicate: boolean }> {
  const cipher = await meetingCipher(db, input.meetingId);
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO meeting_screenshots (meeting_id, at, mime, bytes, image, app_name, window_title) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (meeting_id, at) DO NOTHING RETURNING id::text`,
    [input.meetingId, input.at, input.mime, input.image.byteLength, Buffer.from(cipher.sealBytes(input.image)), cipher.seal(input.app ?? ""), cipher.seal(input.window ?? "")],
  );
  if (inserted.rows[0]) return { id: inserted.rows[0].id, duplicate: false };
  const existing = await db.query<{ id: string }>("SELECT id::text FROM meeting_screenshots WHERE meeting_id = $1 AND at = $2", [input.meetingId, input.at]);
  return { id: existing.rows[0]?.id ?? "", duplicate: true };
}

export async function listScreenshots(db: Db, meetingId: string): Promise<MeetingScreenshot[]> {
  const result = await db.query<{ id: string; at: Date; app_name: string; window_title: string }>(
    "SELECT id::text, at, app_name, window_title FROM meeting_screenshots WHERE meeting_id = $1 ORDER BY at, id",
    [meetingId],
  );
  if (result.rows.length === 0) return [];
  const cipher = await meetingCipher(db, meetingId);
  return result.rows.map((row) => ({ id: row.id, at: row.at.toISOString(), app: cipher.open(row.app_name), window: cipher.open(row.window_title) }));
}

export async function readScreenshot(db: Db, meetingId: string, id: string): Promise<StoredScreenshot | null> {
  if (!isScreenshotId(id)) return null;
  const result = await db.query<{ mime: ScreenshotMime; image: Buffer }>("SELECT mime, image FROM meeting_screenshots WHERE meeting_id = $1 AND id = $2", [meetingId, id]);
  const row = result.rows[0];
  if (!row) return null;
  const image = openStoredBytes(await meetingCipher(db, meetingId), new Uint8Array(row.image), `screenshot ${id} of ${meetingId}`);
  return image ? { mime: row.mime, image } : null;
}

export type ScreenshotForModel = { id: string; at: string; app: string; window: string; mime: ScreenshotMime; image: Uint8Array };

const MODEL_IMAGE_MAX_BYTES = 3_500_000;

export function spreadPick<Item>(items: Item[], max: number): Item[] {
  if (items.length <= max) return items;
  if (max <= 0) return [];
  if (max === 1) return items.slice(0, 1);
  const picked: Item[] = [];
  for (let slot = 0; slot < max; slot += 1) {
    const item = items[Math.round((slot * (items.length - 1)) / (max - 1))];
    if (item !== undefined) picked.push(item);
  }
  return picked;
}

export async function screenshotsForModel(db: Db, meetingId: string, max: number): Promise<ScreenshotForModel[]> {
  const listed = await db.query<{ id: string; at: Date; bytes: number; app_name: string; window_title: string }>(
    "SELECT id::text, at, bytes, app_name, window_title FROM meeting_screenshots WHERE meeting_id = $1 AND bytes <= $2 ORDER BY at, id",
    [meetingId, MODEL_IMAGE_MAX_BYTES],
  );
  const chosen = spreadPick(listed.rows, max);
  if (chosen.length === 0) return [];
  const images = await db.query<{ id: string; mime: ScreenshotMime; image: Buffer }>(
    "SELECT id::text, mime, image FROM meeting_screenshots WHERE meeting_id = $1 AND id = ANY($2::bigint[])",
    [meetingId, chosen.map((row) => row.id)],
  );
  const byId = new Map(images.rows.map((row) => [row.id, row]));
  const cipher = await meetingCipher(db, meetingId);
  return chosen.flatMap((row) => {
    const stored = byId.get(row.id);
    const image = stored ? openStoredBytes(cipher, new Uint8Array(stored.image), `screenshot ${row.id} of ${meetingId}`) : null;
    return stored && image ? [{ id: row.id, at: row.at.toISOString(), app: cipher.open(row.app_name), window: cipher.open(row.window_title), mime: stored.mime, image }] : [];
  });
}
