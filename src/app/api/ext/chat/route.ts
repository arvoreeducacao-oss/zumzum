import { extensionPreflight, extRoute, json, readJsonBody } from "@/lib/http";
import { handleMeetChatBatch, parseMeetChatBatch } from "@/lib/meet-chat";

export const dynamic = "force-dynamic";

const CHAT_BATCH_BYTES = 512 * 1024;

export const OPTIONS = extensionPreflight;

export const POST = extRoute(async ({ request, user, pool }) => {
  const body = await readJsonBody(request, CHAT_BATCH_BYTES);
  const now = new Date();
  return json(await handleMeetChatBatch(pool, user, parseMeetChatBatch(body, now.getTime()), now));
});
