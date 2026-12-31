import { rm } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { databaseConfig } from "./lib/database-config.mjs";
import { parseArguments } from "./lib/tables.mjs";

const options = parseArguments(process.argv.slice(2));
const connectionString = options.database ?? process.env.DATABASE_URL;
const days = Number(options["older-than-days"]);
if (!connectionString || !Number.isFinite(days) || days < 1) {
  console.error("Uso: node scripts/purge.mjs --older-than-days 90 [--confirm]");
  console.error("Sem --confirm o script só mostra o que apagaria. Rode o export antes.");
  process.exit(2);
}

const client = new pg.Client(databaseConfig(connectionString));
await client.connect();
try {
  const doomed = await client.query(
    "SELECT id, title, deleted_at FROM meetings WHERE deleted_at IS NOT NULL AND deleted_at < now() - make_interval(days => $1) ORDER BY deleted_at",
    [days],
  );
  console.log(`${doomed.rows.length} reuniões na lixeira há mais de ${days} dias.`);
  for (const row of doomed.rows) console.log(`  ${row.id}  ${row.deleted_at.toISOString()}  ${row.title}`);
  if (options.confirm !== true) {
    console.log("Nada foi apagado. Rode de novo com --confirm para apagar de verdade.");
  } else if (doomed.rows.length > 0) {
    const ids = doomed.rows.map((row) => row.id);
    await client.query("BEGIN");
    for (const table of ["task_marks", "ask_messages", "note_versions", "notes", "audio_chunks", "meeting_screenshots", "transcript_lines"]) {
      await client.query(`DELETE FROM ${table} WHERE meeting_id = ANY($1::text[])`, [ids]);
    }
    await client.query("DELETE FROM meetings WHERE id = ANY($1::text[])", [ids]);
    await client.query("COMMIT");
    const dataDirectory = path.resolve(process.env.DATA_DIR ?? "./data");
    for (const id of ids) {
      await rm(path.join(dataDirectory, "pending-audio", id), { recursive: true, force: true });
    }
    console.log(`${ids.length} reuniões apagadas de verdade.`);
  }
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await client.end();
}
