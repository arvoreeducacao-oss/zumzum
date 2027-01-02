import { afterEach, describe, expect, it, vi } from "vitest";
import { appDictationView, type AppDictationView, followAppDictation, hasAppKeyboard, keyboardSteps } from "@/lib/app-dictation";

const READY: AppDictationView = { microphone: "granted", keyboard: true, openAccess: true, connected: true };

function insideApp(version = 1, view: AppDictationView | null = null) {
  const page = Object.assign(new EventTarget(), { toolsAppDictation: { version, view } });
  vi.stubGlobal("window", page);
  return page;
}

afterEach(() => vi.unstubAllGlobals());

describe("the keyboard the phone app lends", () => {
  it("does not exist in a browser or in a version this page does not know", () => {
    expect(hasAppKeyboard()).toBe(false);
    insideApp(2, READY);
    expect(hasAppKeyboard()).toBe(false);
    expect(appDictationView()).toBeNull();
  });

  it("is followed while it changes", () => {
    const page = insideApp(1, READY);
    const notify = vi.fn();
    const leave = followAppDictation(notify);
    page.dispatchEvent(new Event("toolsappdictationready"));
    page.dispatchEvent(new Event("toolsappdictation"));
    leave();
    page.dispatchEvent(new Event("toolsappdictation"));
    expect(notify).toHaveBeenCalledTimes(2);
    expect(appDictationView()).toEqual(READY);
  });
});

describe("keyboardSteps", () => {
  const done = (view: AppDictationView | null) => keyboardSteps(view).map((step) => step.done);

  it("counts nothing before the app answers", () => {
    expect(done(null)).toEqual([false, false, false]);
  });

  it("counts a refused microphone as missing", () => {
    expect(done({ ...READY, microphone: "denied" })).toEqual([false, true, true]);
  });

  it("asks to open the keyboard once when only the full access is unknown", () => {
    expect(keyboardSteps({ ...READY, openAccess: false })[2]?.detail).toContain("abra o teclado");
  });
});
