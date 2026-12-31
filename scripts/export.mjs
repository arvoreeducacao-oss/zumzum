import { writeFile } from "node:fs/promises";
import pg from "pg";
import { databaseConfig } from "./lib/database-config.mjs";
import { parseArguments, TABLES_IN_RESTORE_ORDER } from "./lib/tables.mjs";

const options = parseArguments(process.argv.slice(2));
const connectionString = options.database ?? process.env.DATABASE_URL;
if (!connectionString) {
  console.error("Informe --database ou defina DATABASE_URL.");
  process.exit(2);
}
const userEmail = typeof options.user === "string" ? options.user.trim().toLowerCase() : null;
const outputPath = typeof options.out === "string" ? options.out : `aveia-export-${userEmail ?? "tudo"}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;

const USER_SCOPED_QUERIES = {
  users: "SELECT to_jsonb(t) AS row FROM users t WHERE t.id = $1",
  folders: "SELECT to_jsonb(t) AS row FROM folders t WHERE t.id IN (SELECT folder_id FROM folder_members WHERE user_id = $1)",
  folder_members: "SELECT to_jsonb(t) AS row FROM folder_members t WHERE t.user_id = $1",
  glossary_terms: "SELECT to_jsonb(t) AS row FROM glossary_terms t WHERE t.folder_id IN (SELECT folder_id FROM folder_members WHERE user_id = $1) AND t.created_by = $1",
  device_tokens: "SELECT to_jsonb(t) - 'token_hash' AS row FROM device_tokens t WHERE t.user_id = $1",
  templates: "SELECT to_jsonb(t) AS row FROM templates t WHERE t.owner_id = $1",
  meetings: "SELECT to_jsonb(t) AS row FROM meetings t WHERE t.owner_id = $1",
  transcript_lines: "SELECT to_jsonb(t) AS row FROM transcript_lines t WHERE t.meeting_id IN (SELECT id FROM meetings WHERE owner_id = $1) ORDER BY t.id",
  audio_chunks: "SELECT to_jsonb(t) AS row FROM audio_chunks t WHERE t.meeting_id IN (SELECT id FROM meetings WHERE owner_id = $1) ORDER BY t.id",
  notes: "SELECT to_jsonb(t) AS row FROM notes t WHERE t.meeting_id IN (SELECT id FROM meetings WHERE owner_id = $1)",
  note_versions: "SELECT to_jsonb(t) AS row FROM note_versions t WHERE t.meeting_id IN (SELECT id FROM meetings WHERE owner_id = $1) ORDER BY t.id",
  ask_messages: "SELECT to_jsonb(t) AS row FROM ask_messages t WHERE t.user_id = $1 ORDER BY t.id",
  task_marks: "SELECT to_jsonb(t) AS row FROM task_marks t WHERE t.user_id = $1 ORDER BY t.meeting_id, t.task_id",
};

const client = new pg.Client(databaseConfig(connectionString));
await client.connect();
try {
  await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  let userId = null;
  if (userEmail) {
    const found = await client.query("SELECT id FROM users WHERE email = $1", [userEmail]);
    if (found.rows.length === 0) {
      console.error(`Não encontrei o usuário ${userEmail}.`);
      process.exit(1);
    }
    userId = found.rows[0].id;
  }
  const tables = {};
  const counts = {};
  for (const table of TABLES_IN_RESTORE_ORDER) {
    const result = userId
      ? await client.query(USER_SCOPED_QUERIES[table], [userId])
      : await client.query(`SELECT to_jsonb(t) AS row FROM ${table} t`);
    tables[table] = result.rows.map((entry) => entry.row);
    counts[table] = tables[table].length;
  }
  await client.query("COMMIT");
  const dump = {
    format: "aveia-export",
    version: 1,
    scope: userEmail ? { kind: "user", email: userEmail } : { kind: "all" },
    exportedAt: new Date().toISOString(),
    counts,
    tables,
  };
  await writeFile(outputPath, JSON.stringify(dump));
  console.log(`Exportado para ${outputPath}`);
  for (const [table, total] of Object.entries(counts)) console.log(`  ${table}: ${total}`);
} finally {
  await client.end();
}
