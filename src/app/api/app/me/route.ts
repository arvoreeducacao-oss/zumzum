import { appMirrorUrl } from "@/lib/app-session";
import { liveTranscriptionOn } from "@/lib/config";
import { endToEndFor } from "@/lib/e2e-keys";
import { transcriberForUser, usesElevenLabs } from "@/lib/elevenlabs";
import { extRoute, json } from "@/lib/http";
import { organization } from "@/lib/organization";

export const dynamic = "force-dynamic";

export const GET = extRoute(async ({ user, pool }) => {
  const [transcriber, elevenLabs] = await Promise.all([transcriberForUser(pool, user.id), usesElevenLabs(pool, user.id)]);
  return json({
    email: user.email,
    name: user.name,
    appUrl: appMirrorUrl(),
    serverTranscription: transcriber !== null,
    speakerSeparation: elevenLabs !== null,
    liveTranscript: liveTranscriptionOn(),
    endToEnd: endToEndFor(user),
    organization: organization(),
  });
}, "app");
