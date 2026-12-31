import { requestColmeiaAudio } from "@/lib/colmeia-audio-handlers";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ externalId: string }> }): Promise<Response> {
  const { externalId } = await context.params;
  return requestColmeiaAudio(request, externalId);
}
