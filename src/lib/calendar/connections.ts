import type { Db } from "../db";

export type CalendarConnection = { googleEmail: string; refreshTokenSealed: string; connectedAt: string };

type Row = { google_email: string; refresh_token_sealed: string; connected_at: Date };

export async function readConnection(db: Db, userId: string): Promise<CalendarConnection | null> {
  const result = await db.query<Row>(
    "SELECT google_email, refresh_token_sealed, connected_at FROM calendar_connections WHERE user_id = $1",
    [userId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return { googleEmail: row.google_email, refreshTokenSealed: row.refresh_token_sealed, connectedAt: row.connected_at.toISOString() };
}

export async function saveConnection(db: Db, userId: string, googleEmail: string, refreshTokenSealed: string): Promise<void> {
  await db.query(
    `INSERT INTO calendar_connections (user_id, google_email, refresh_token_sealed)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE
       SET google_email = EXCLUDED.google_email, refresh_token_sealed = EXCLUDED.refresh_token_sealed, connected_at = now()`,
    [userId, googleEmail, refreshTokenSealed],
  );
}

export async function dropConnection(db: Db, userId: string): Promise<void> {
  await db.query("DELETE FROM calendar_connections WHERE user_id = $1", [userId]);
}
