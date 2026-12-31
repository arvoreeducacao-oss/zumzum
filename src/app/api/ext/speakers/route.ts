import { extensionPreflight, extRoute, json, readJsonBody } from "@/lib/http";
import { handleSpeakerBatch, parseSpeakerBatch } from "@/lib/speaker-turns";

export const dynamic = "force-dynamic";

const SPEAKER_BATCH_BYTES = 1024 * 1024;

export const OPTIONS = extensionPreflight;

export const POST = extRoute(async ({ request, user, pool }) => {
  const body = await readJsonBody(request, SPEAKER_BATCH_BYTES);
  const now = new Date();
  return json(await handleSpeakerBatch(pool, user, parseSpeakerBatch(body, now.getTime()), now));
});
