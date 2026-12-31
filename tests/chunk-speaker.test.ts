import { describe, expect, it } from "vitest";
import { APP_SYSTEM_SPEAKER_LABEL, chunkSpeaker, isMixedSpeakerLabel, MIC_SPEAKER_LABEL, TAB_SPEAKER_LABEL } from "@/lib/route-helpers";

describe("chunkSpeaker", () => {
  it("labels the microphone as Microfone when the recording has no call audio", () => {
    expect(chunkSpeaker({ source: "audio", ownerName: "Lia Moreira", audioSources: ["mic"] }, "mic")).toBe(MIC_SPEAKER_LABEL);
    expect(chunkSpeaker({ source: "audio", ownerName: "Lia Moreira", audioSources: [] }, "mic")).toBe(MIC_SPEAKER_LABEL);
  });

  it("gives the microphone to the person recording once the call audio comes in", () => {
    expect(chunkSpeaker({ source: "audio", ownerName: "Lia Moreira", audioSources: ["mic", "tab"] }, "mic")).toBe("Lia Moreira");
    expect(chunkSpeaker({ source: "audio", ownerName: "Lia Moreira", audioSources: ["mic", "tab"] }, "tab")).toBe(TAB_SPEAKER_LABEL);
  });

  it("keeps the desktop app labels", () => {
    expect(chunkSpeaker({ source: "app", ownerName: "Lia Moreira", audioSources: ["mic"] }, "mic")).toBe("Lia Moreira");
    expect(chunkSpeaker({ source: "app", ownerName: "Lia Moreira", audioSources: ["mic", "tab"] }, "tab")).toBe(APP_SYSTEM_SPEAKER_LABEL);
  });

  it("treats the three source labels as voices, not people", () => {
    for (const label of [MIC_SPEAKER_LABEL, TAB_SPEAKER_LABEL, APP_SYSTEM_SPEAKER_LABEL]) expect(isMixedSpeakerLabel(label)).toBe(true);
    expect(isMixedSpeakerLabel("Lia Moreira")).toBe(false);
  });
});
