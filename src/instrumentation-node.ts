import { getPool } from "./lib/db";
import { granolaSealKey } from "./lib/granola/auth";
import { resumeInterruptedGranolaCopies } from "./lib/granola/imports";
import { startBackgroundSweeper } from "./lib/jobs";
import { startMeetingSoonNotices } from "./lib/meeting-soon";
import { migrateOnBoot } from "./lib/migrate";

export async function bootNodeRuntime(): Promise<void> {
  let pool;
  try {
    pool = getPool();
    await migrateOnBoot(pool, (message) => console.log(`[aveia] ${message}`));
    startBackgroundSweeper(pool);
    startMeetingSoonNotices(pool);
  } catch (error) {
    console.error("[aveia] o boot parou: o banco não está migrado", error);
    process.exit(1);
  }
  const sealKey = granolaSealKey();
  if (!sealKey) return;
  try {
    const resumed = await resumeInterruptedGranolaCopies(pool, { sealKey });
    if (resumed > 0) console.log(`[aveia] cópias do Granola retomadas: ${resumed}`);
  } catch (error) {
    console.error("[aveia] não consegui retomar as cópias do Granola", error instanceof Error ? error.message : error);
  }
}
