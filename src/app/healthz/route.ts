import { getPool } from "@/lib/db";
import { json } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    await getPool().query("SELECT 1");
    return json({ ok: true });
  } catch {
    return json({ ok: false, error: "database" }, { status: 503 });
  }
}
