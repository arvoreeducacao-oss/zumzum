import { describe, expect, it } from "vitest";
import { GET as previousKey } from "@/app/api/app/enxame/audio-key/route";
import { GET as currentKey } from "@/app/api/app/colmeia/audio-key/route";
import { GET as previousPending } from "@/app/api/app/e2e/enxame/pending/route";
import { POST as previousSend } from "@/app/api/app/e2e/meetings/[id]/enxame/route";
import { POST as previousAudio } from "@/app/api/app/meetings/[id]/enxame-audio/route";
import { POST as previousRequest } from "@/app/api/enxame/meetings/[externalId]/audio/route";
import { colmeiaSetting } from "@/lib/colmeia-settings";

describe("the Colmeia names beside the previous ones", () => {
  it("reads the setting with the previous name while the new one is not set", () => {
    expect(colmeiaSetting({ ENXAME_HOOK_URL: "https://a.example" }, "COLMEIA_HOOK_URL")).toBe("https://a.example");
    expect(colmeiaSetting({ AVEIA_ENXAME: "on" }, "AVEIA_COLMEIA")).toBe("on");
    expect(colmeiaSetting({ ENXAME_HOOK_URL: "https://a.example", COLMEIA_HOOK_URL: "https://b.example" }, "COLMEIA_HOOK_URL")).toBe("https://b.example");
    expect(colmeiaSetting({}, "COLMEIA_HOOK_URL")).toBeUndefined();
  });

  it("keeps every address the installed app already calls", async () => {
    for (const handler of [previousKey, currentKey, previousPending, previousSend, previousAudio, previousRequest]) expect(handler).toBeTypeOf("function");
  });
});
