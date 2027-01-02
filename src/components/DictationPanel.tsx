import { getPool } from "@/lib/db";
import { dictationStats, listDictations } from "@/lib/dictation/history";
import { loadDictationPreferences } from "@/lib/dictation/preferences";
import { requireCurrentUser } from "@/lib/session";
import { DictationSettings } from "./DictationSettings";

export async function DictationPanel({ inPhoneApp = false }: { inPhoneApp?: boolean }) {
  const user = await requireCurrentUser();
  const pool = getPool();
  const [preferences, history, stats] = await Promise.all([loadDictationPreferences(pool, user.id), listDictations(pool, user.id), dictationStats(pool, user.id)]);
  return <DictationSettings initialPreferences={preferences} initialHistory={history} stats={stats} inPhoneApp={inPhoneApp} />;
}
