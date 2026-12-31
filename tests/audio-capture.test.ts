import { describe, expect, it } from "vitest";
import { browserRecording, browserSubject, desktopSystemName, isAppleMobileUserAgent, isMobileDevice, microphoneCutMessage, microphoneErrorMessage, sourcesWithoutEnded, TAB_CUT_MESSAGE } from "@/lib/audio-capture";

const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0";
const FIREFOX_WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0";
const CHROME_LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const EDGE = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0";
const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const SAFARI_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const SAFARI_IPAD = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const FIREFOX_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/143.0 Mobile/15E148 Safari/605.1.15";

const CHROME_ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36";
const SAFARI_IPAD_DESKTOP_MODE = SAFARI;

describe("what each browser can record", () => {
  it("records the microphone and a tab in browsers built on Chromium, on a computer", () => {
    for (const userAgent of [CHROME_LINUX, EDGE]) expect(browserRecording({ userAgent, chromium: true, touchPoints: 0 })).toEqual({ kind: "mic-and-tab" });
  });

  it("records only the microphone on Safari and Firefox on a computer", () => {
    expect(browserRecording({ userAgent: SAFARI, chromium: false, touchPoints: 0 })).toEqual({ kind: "mic-only" });
    expect(browserRecording({ userAgent: FIREFOX_LINUX, chromium: false, touchPoints: 0 })).toEqual({ kind: "mic-only" });
    expect(browserSubject("Mozilla/5.0 (X11; Linux x86_64) Unknown/1.0")).toBe("Este navegador");
  });

  it("records only the microphone on phones and tablets, including the iPad that says Macintosh", () => {
    for (const userAgent of [SAFARI_IPHONE, SAFARI_IPAD, FIREFOX_IOS]) expect(browserRecording({ userAgent, chromium: false, touchPoints: 5 })).toEqual({ kind: "mic-only" });
    expect(browserRecording({ userAgent: CHROME_ANDROID, chromium: true, touchPoints: 5 })).toEqual({ kind: "mic-only" });
    expect(isMobileDevice({ userAgent: SAFARI_IPAD_DESKTOP_MODE, touchPoints: 5 })).toBe(true);
    expect(isMobileDevice({ userAgent: SAFARI, touchPoints: 0 })).toBe(false);
  });

  it("names the computer system for the app download", () => {
    expect(desktopSystemName(SAFARI, "MacIntel")).toBe("Mac");
    expect(desktopSystemName(FIREFOX_WINDOWS, "Win32")).toBe("Windows");
    expect(desktopSystemName(FIREFOX_LINUX, "Linux x86_64")).toBe("Linux");
    expect(desktopSystemName(CHROME_ANDROID, "Linux armv8l")).toBeNull();
  });
});

describe("mensagem quando o microfone não abre", () => {
  it("reconhece iPhone e iPad, e não confunde com o Safari do Mac", () => {
    expect(isAppleMobileUserAgent(SAFARI_IPHONE)).toBe(true);
    expect(isAppleMobileUserAgent(SAFARI_IPAD)).toBe(true);
    expect(isAppleMobileUserAgent(FIREFOX_IOS)).toBe(true);
    expect(isAppleMobileUserAgent(SAFARI)).toBe(false);
    expect(isAppleMobileUserAgent(CHROME_LINUX)).toBe(false);
  });

  it("no iPhone, a permissão negada ensina a tocar de novo e o caminho nos Ajustes", () => {
    const message = microphoneErrorMessage({ name: "NotAllowedError" }, SAFARI_IPHONE);
    expect(message).toContain("O iPhone não liberou o microfone");
    expect(message).toContain("Tentar de novo");
    expect(message).toContain("Ajustes > Apps > Safari > Microfone");
    expect(microphoneErrorMessage({ name: "NotAllowedError" }, SAFARI_IPAD)).toContain("O iPad não liberou");
  });

  it("no computador, a permissão negada aponta para as permissões do site", () => {
    expect(microphoneErrorMessage({ name: "NotAllowedError" }, CHROME_LINUX)).toBe("O navegador não liberou o microfone. Libere nas permissões do site e tente de novo.");
    expect(microphoneErrorMessage({ name: "SecurityError" }, SAFARI)).toBe("O navegador não liberou o microfone. Libere nas permissões do site e tente de novo.");
  });

  it("separa aparelho sem microfone e microfone ocupado da permissão negada", () => {
    for (const userAgent of [SAFARI_IPHONE, CHROME_LINUX]) {
      expect(microphoneErrorMessage({ name: "NotFoundError" }, userAgent)).toBe("Não achei nenhum microfone neste aparelho.");
      expect(microphoneErrorMessage({ name: "NotReadableError" }, userAgent)).toBe("Outro app está usando o microfone. Feche o outro app e tente de novo.");
    }
  });

  it("erro sem nome cai na mensagem de permissão", () => {
    expect(microphoneErrorMessage(new Error("x"), CHROME_LINUX)).toContain("O navegador não liberou o microfone");
    expect(microphoneErrorMessage(undefined, SAFARI_IPHONE)).toContain("O iPhone não liberou o microfone");
  });
});

describe("message when the microphone stops in the middle of a recording", () => {
  it("asks the phone to keep the page open and offers to try again", () => {
    for (const userAgent of [SAFARI_IPHONE, CHROME_ANDROID]) {
      const message = microphoneCutMessage({ userAgent, touchPoints: 5 });
      expect(message).toMatch(/^O celular cortou o microfone\. /);
      expect(message).toContain("Deixe o ZumZum aberto e a tela ligada");
      expect(message).toContain("Tentar de novo");
    }
  });

  it("on a computer, points to the microphone itself", () => {
    expect(microphoneCutMessage({ userAgent: CHROME_LINUX, touchPoints: 0 })).toBe("O microfone parou de mandar som. Confira se ele continua ligado e clique em Tentar de novo.");
  });
});

describe("tab audio that stops", () => {
  it("drops only the tab from the sources so the recording offers the tab again", () => {
    expect(sourcesWithoutEnded(["mic", "tab"], "tab")).toEqual(["mic"]);
    expect(sourcesWithoutEnded(["tab"], "tab")).toEqual([]);
  });

  it("tells the person what stopped and what to do", () => {
    expect(TAB_CUT_MESSAGE).toBe("A aba da reunião parou de mandar som. Escolha a aba de novo para o ZumZum continuar ouvindo quem está do outro lado.");
  });
});
