import type { Pool } from "pg";

export async function withJobLock<T>(pool: Pool, name: string, run: () => Promise<T>): Promise<T | null> {
  const client = await pool.connect();
  try {
    const lock = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [name]);
    if (!lock.rows[0]?.locked) return null;
    try {
      return await run();
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [name]);
    }
  } finally {
    client.release();
  }
}
