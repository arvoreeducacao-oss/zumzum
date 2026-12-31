import pg from "pg";
import { countUnsealed, sealAllContent } from "./lib/content-backfill.mjs";
import { contentEncryptionOn, contentKeyProviderName } from "./lib/content-crypto.mjs";
import { databaseConfig } from "./lib/database-config.mjs";
import { parseArguments } from "./lib/tables.mjs";

const options = parseArguments(process.argv.slice(2));
const connectionString = options.database ?? process.env.DATABASE_URL;
if (!connectionString) {
  console.error("Usage: node scripts/encrypt-content.mjs [--apply] [--meeting <id>] [--batch <n>]");
  console.error("Set DATABASE_URL or pass --database. Without --apply the script only counts what it would encrypt.");
  process.exit(2);
}

const pool = new pg.Pool({ ...databaseConfig(connectionString), max: 2 });
try {
  const before = await countUnsealed(pool);
  console.log("Values still in clear text:", JSON.stringify(before));
  if (options.apply !== true) {
    console.log("Dry run: nothing was written. Run again with --apply to encrypt.");
  } else {
    console.log(`Key provider: ${contentKeyProviderName()}`);
    if (!contentEncryptionOn()) console.warn("AVEIA_CONTENT_ENCRYPTION is not on: meetings created after this run stay in clear text.");
    const batch = Number(options.batch);
    const sealed = await sealAllContent(pool, {
      batch: Number.isInteger(batch) && batch > 0 ? batch : 100,
      meetingId: typeof options.meeting === "string" ? options.meeting : undefined,
      log: (message) => console.log(message),
    });
    console.log("Encrypted:", JSON.stringify(sealed));
    console.log("Values still in clear text:", JSON.stringify(await countUnsealed(pool)));
  }
} finally {
  await pool.end();
}
