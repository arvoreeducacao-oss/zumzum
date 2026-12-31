import pg from "pg";
import { databaseConfig } from "../../scripts/lib/database-config.mjs";

export type QueryResult<Row> = { rows: Row[]; rowCount: number | null };

export type Db = {
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<QueryResult<Row>>;
};

type GlobalWithPool = typeof globalThis & { aveiaPool?: pg.Pool };

pg.types.setTypeParser(20, (value) => Number(value));

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ ...databaseConfig(connectionString), max: 10, idleTimeoutMillis: 30_000 });
}

export function getPool(): pg.Pool {
  const holder = globalThis as GlobalWithPool;
  if (!holder.aveiaPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL não está definida.");
    }
    holder.aveiaPool = createPool(connectionString);
  }
  return holder.aveiaPool;
}

export async function withTransaction<Result>(
  pool: pg.Pool,
  work: (client: Db) => Promise<Result>,
): Promise<Result> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client as unknown as Db);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
