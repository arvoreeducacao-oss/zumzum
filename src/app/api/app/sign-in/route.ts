import { allowedDomains } from "@/lib/config";
import { getPool } from "@/lib/db";
import { HttpError } from "@/lib/errors";
import { fetchGoogleKeys, googleAppClientIds, personOfGoogleToken } from "@/lib/google-id-token";
import { errorResponse, json, readJsonBody } from "@/lib/http";
import { cleanPreferredName } from "@/lib/identity";
import { createDeviceToken, ensureUser } from "@/lib/users";

export const dynamic = "force-dynamic";

const DEFAULT_LABEL = "App no celular";
const MAX_BODY_BYTES = 16 * 1024;

export async function POST(request: Request): Promise<Response> {
  try {
    const clientIds = googleAppClientIds();
    if (clientIds.length === 0) throw new HttpError(404, "sign-in-off", "Este servidor não aceita o login pelo app do celular.");
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    const person = personOfGoogleToken(typeof body.credential === "string" ? body.credential : "", {
      keys: await fetchGoogleKeys(),
      clientIds,
      domains: allowedDomains(),
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    if (!person) throw new HttpError(401, "unauthenticated", "Entre de novo com o Google da empresa.");
    const pool = getPool();
    const user = await ensureUser(pool, { email: person.email, preferredName: cleanPreferredName(person.name) });
    const label = typeof body.label === "string" && body.label.trim() ? body.label.trim() : DEFAULT_LABEL;
    const created = await createDeviceToken(pool, user.id, label, "app");
    return json({ token: created.token, entry: created.device }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
