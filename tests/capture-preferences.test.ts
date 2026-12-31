import { describe, expect, it } from "vitest";
import { DEFAULT_CAPTURE_PREFERENCES, DEFAULT_CONSENT_MESSAGE, parseCapturePatch, parseCapturePreferences } from "@/lib/capture-preferences";

describe("preferências de captura", () => {
  it("sem nada salvo devolve o padrão", () => {
    expect(parseCapturePreferences(null)).toEqual(DEFAULT_CAPTURE_PREFERENCES);
    expect(parseCapturePreferences({ transcriber: "server" })).toEqual(DEFAULT_CAPTURE_PREFERENCES);
    expect(DEFAULT_CAPTURE_PREFERENCES).toMatchObject({ meetingDetectionNotify: true, autoStart: false, consentAutoPostMeet: false, inactivityStopMinutes: 15 });
  });

  it("valor salvo estragado cai no padrão campo a campo", () => {
    const parsed = parseCapturePreferences({
      capture: { meetingDetectionNotify: "sim", autoStart: true, inactivityStopMinutes: 999, mutedApps: ["Zoom", "zoom", 3, "com espaço"], consentMessage: "   ", inactivityWarningSeconds: 1 },
    });
    expect(parsed).toEqual({ ...DEFAULT_CAPTURE_PREFERENCES, autoStart: true, mutedApps: ["zoom"] });
  });

  it("o patch só leva os campos enviados e normaliza", () => {
    expect(parseCapturePatch({})).toEqual({});
    expect(parseCapturePatch({ mutedApps: [" Slack ", "slack", "us.zoom.xos"], consentMessage: "  Oi,\n  gravando.  " })).toEqual({ mutedApps: ["slack", "us.zoom.xos"], consentMessage: "Oi, gravando." });
    expect(parseCapturePatch({ consentMessage: "" })).toEqual({ consentMessage: DEFAULT_CONSENT_MESSAGE });
    expect(parseCapturePatch({ inactivityStopMinutes: 0, autoStart: false })).toEqual({ inactivityStopMinutes: 0, autoStart: false });
    expect(parseCapturePatch({ inactivityWarningSeconds: 5, outro: 1 })).toEqual({});
  });

  it("patch inválido é recusado com mensagem", () => {
    expect(() => parseCapturePatch({ autoStart: "true" })).toThrow(/autoStart/);
    expect(() => parseCapturePatch({ inactivityStopMinutes: 1.5 })).toThrow(/minutos/);
    expect(() => parseCapturePatch({ inactivityStopMinutes: -1 })).toThrow(/minutos/);
    expect(() => parseCapturePatch({ mutedApps: "zoom" })).toThrow(/apps/);
    expect(() => parseCapturePatch({ mutedApps: ["<script>"] })).toThrow(/apps/);
    expect(() => parseCapturePatch({ mutedApps: Array.from({ length: 51 }, (_, index) => `app${index}`) })).toThrow(/apps/);
    expect(() => parseCapturePatch({ consentMessage: "a".repeat(501) })).toThrow(/500/);
    expect(() => parseCapturePatch({ consentMessage: 5 })).toThrow(/texto/);
  });
});
