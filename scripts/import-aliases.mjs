import { readFile } from "node:fs/promises";
import pg from "pg";
import { importAliases, readAliasEntries } from "./lib/alias-import.mjs";
import { databaseConfig } from "./lib/database-config.mjs";
import { parseArguments } from "./lib/tables.mjs";

const options = parseArguments(process.argv.slice(2));
const connectionString = options.database ?? process.env.DATABASE_URL;
if (!connectionString || typeof options.file !== "string") {
  console.error("Uso: node scripts/import-aliases.mjs --file apelidos.json [--confirm]");
  console.error("O JSON liga e-mail a nome de exibição: {\"pessoa@empresa.com\": \"Apelido\"} ou [{\"email\": \"...\", \"name\": \"...\"}].");
  console.error("Sem --confirm o script só conta o que entraria.");
  process.exit(2);
}

const entries = readAliasEntries(JSON.parse(await readFile(options.file, "utf8")));
const client = new pg.Client(databaseConfig(connectionString));
await client.connect();
try {
  await client.query("BEGIN");
  const summary = await importAliases(client, entries, { confirm: options.confirm === true });
  await client.query("COMMIT");
  console.log(`${entries.length} linhas lidas.`);
  console.log(`${summary.added} apelidos ${options.confirm === true ? "gravados" : "entrariam"} com origem slack.`);
  console.log(`${summary.already} já existiam, ${summary.noUser} sem conta no ZumZum, ${summary.skipped} ignorados (iguais ao nome, inválidos ou acima do limite).`);
  if (options.confirm !== true) console.log("Nada foi gravado. Rode de novo com --confirm para gravar.");
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end();
}
