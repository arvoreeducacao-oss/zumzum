import { afterEach, describe, expect, it, vi } from "vitest";
import { appDictation, appDictationView, type AppDictationView, appKeyboardPhone, expectedKeyboardPhone, followAppDictation, type KeyboardPhone, keyboardSteps } from "@/lib/app-dictation";

const READY: AppDictationView = { microphone: "granted", keyboard: true, openAccess: true, connected: true };

function insideApp(version = 1, view: AppDictationView | null = null, phone?: KeyboardPhone) {
  const page = Object.assign(new EventTarget(), { toolsAppDictation: { version, view, phone } });
  vi.stubGlobal("window", page);
  return page;
}

afterEach(() => vi.unstubAllGlobals());

describe("the keyboard the phone app lends", () => {
  it("does not exist in a browser or in a version this page does not know", () => {
    expect(appKeyboardPhone()).toBeNull();
    insideApp(3, READY);
    expect(appDictation()).toBeNull();
    expect(appKeyboardPhone()).toBeNull();
    expect(appDictationView()).toBeNull();
  });

  it("is of an iPhone when the app does not say the phone", () => {
    insideApp(1, READY);
    expect(appKeyboardPhone()).toBe("ios");
    insideApp(2, READY, "android");
    expect(appKeyboardPhone()).toBe("android");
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

describe("expectedKeyboardPhone", () => {
  it.each([
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) ExampleTools/1", "ios"],
    ["Mozilla/5.0 (Linux; Android 16; Pixel 9) ExampleTools/1", "android"],
    ["Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/140", null],
    ["", null],
  ])("reads %s as %s", (userAgent, phone) => {
    expect(expectedKeyboardPhone(userAgent)).toBe(phone);
  });
});

describe("keyboardSteps", () => {
  const done = (view: AppDictationView | null, phone: KeyboardPhone = "ios") => keyboardSteps(view, phone).map((step) => step.done);

  it("asks an Android phone only for the microphone and the keyboard", () => {
    expect(done(null, "android")).toEqual([false, false]);
    expect(done({ ...READY, openAccess: false }, "android")).toEqual([true, true]);
  });

  it("counts nothing before the app answers", () => {
    expect(done(null)).toEqual([false, false, false]);
  });

  it("counts a refused microphone as missing", () => {
    expect(done({ ...READY, microphone: "denied" })).toEqual([false, true, true]);
  });

  it("asks to open the keyboard once when only the full access is unknown", () => {
    expect(keyboardSteps({ ...READY, openAccess: false }, "ios")[2]?.detail).toContain("abra o teclado");
  });
});
