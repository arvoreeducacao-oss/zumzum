import pg from "pg";
import { databaseConfig } from "./lib/database-config.mjs";
import { parseArguments } from "./lib/tables.mjs";
import { parseTokenKey, resealTokens } from "./lib/token-reseal.mjs";

const options = parseArguments(process.argv.slice(2));
const connectionString = options.database ?? process.env.DATABASE_URL;
const previous = parseTokenKey(process.env.AVEIA_TOKEN_KEY_PREVIOUS);
const current = parseTokenKey(process.env.AVEIA_TOKEN_KEY);
if (!connectionString || !previous || !current) {
  console.error("Usage: node scripts/reseal-token-key.mjs [--apply]");
  console.error("Set DATABASE_URL, AVEIA_TOKEN_KEY_PREVIOUS and AVEIA_TOKEN_KEY. Without --apply the script only counts.");
  process.exit(2);
}

const pool = new pg.Pool({ ...databaseConfig(connectionString), max: 2 });
try {
  const apply = options.apply === true;
  const counts = await resealTokens(pool, { previous, current, apply });
  console.log(apply ? "Resealed:" : "Dry run, nothing was written:", JSON.stringify(counts));
  const unreadable = Object.values(counts).reduce((sum, table) => sum + table.unreadable, 0);
  console.log("Unreadable with either key:", unreadable);
  if (unreadable > 0) process.exitCode = 1;
} finally {
  await pool.end();
}
