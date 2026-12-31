import { parseCaptionBatch } from "@/lib/captions";
import { LIMITS, primaryPublicUrl } from "@/lib/config";
import { endToEndFor } from "@/lib/e2e-keys";
import { handleCaptionBatch } from "@/lib/ext-captions";
import { extensionPreflight, extRoute, json, readJsonBody } from "@/lib/http";
import { summarizeInBackground } from "@/lib/route-helpers";

export const dynamic = "force-dynamic";

export const OPTIONS = extensionPreflight;

export const POST = extRoute(async ({ request, user, pool }) => {
  const body = await readJsonBody(request, LIMITS.captionBatchBytes);
  const now = new Date();
  const batch = parseCaptionBatch(body, now.getTime());
  const response = await handleCaptionBatch(pool, user, batch, {
    now,
    baseUrl: primaryPublicUrl(request),
    sealedOnly: endToEndFor(user),
    onStopped: (meetingId) => summarizeInBackground(pool, meetingId, user.name),
  });
  return json(response);
});
