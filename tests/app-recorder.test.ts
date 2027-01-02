import { afterEach, describe, expect, it, vi } from "vitest";
import { appRecorder, appRecorderView, followAppLevel, followAppRecorder, followStartProblem, IDLE_APP_RECORDER, isInsideToolsApp, refusalReason, waveHeight } from "@/lib/app-recorder";

function insideApp(version = 1) {
  const recorder = {
    version,
    taken: false,
    view: null,
    take: vi.fn(),
  };
  recorder.take.mockImplementation(() => {
    recorder.taken = true;
  });
  const page = Object.assign(new EventTarget(), { toolsAppRecorder: undefined as typeof recorder | undefined });
  vi.stubGlobal("window", page);
  return { page, recorder };
}

afterEach(() => vi.unstubAllGlobals());

describe("followAppRecorder", () => {
  it("takes the recording over when the app offers it after the page loaded", () => {
    const { page, recorder } = insideApp();
    const notify = vi.fn();
    const leave = followAppRecorder(notify);
    expect(appRecorderView()).toBeNull();

    page.toolsAppRecorder = recorder;
    page.dispatchEvent(new Event("toolsapprecorderready"));
    expect(recorder.take).toHaveBeenCalledOnce();
    expect(appRecorderView()).toEqual(IDLE_APP_RECORDER);

    page.dispatchEvent(new Event("toolsapprecorderready"));
    expect(recorder.take).toHaveBeenCalledOnce();
    expect(recorder.take).toHaveBeenCalledWith({ problems: true });

    leave();
    notify.mockClear();
    page.dispatchEvent(new Event("toolsapprecorder"));
    expect(notify).not.toHaveBeenCalled();
  });

  it("ignores a version that this page does not know", () => {
    const { page, recorder } = insideApp(2);
    page.toolsAppRecorder = recorder;
    followAppRecorder(() => undefined)();
    expect(appRecorder()).toBeNull();
    expect(recorder.take).not.toHaveBeenCalled();
  });
});

describe("followAppLevel", () => {
  it("passes on numbers only", () => {
    const { page } = insideApp();
    const levels: number[] = [];
    followAppLevel((level) => levels.push(level));
    page.dispatchEvent(Object.assign(new Event("toolsapprecorderlevel"), { detail: 0.4 }));
    page.dispatchEvent(Object.assign(new Event("toolsapprecorderlevel"), { detail: "loud" }));
    expect(levels).toEqual([0.4]);
  });
});

describe("followStartProblem", () => {
  it("says why the recording did not start, and calls an unknown reason a failure", () => {
    const { page } = insideApp();
    const problems: string[] = [];
    const leave = followStartProblem((problem) => problems.push(problem));
    const tell = (detail: unknown) => page.dispatchEvent(Object.assign(new Event("toolsapprecorderproblem"), { detail }));
    tell("not-allowed");
    tell("something-new");
    leave();
    tell("offline");
    expect(problems).toEqual(["not-allowed", "failed"]);
  });
});

describe("isInsideToolsApp", () => {
  it("knows the app by its name in the browser string", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone) Mobile/15E148 NorthwindTools/1" });
    expect(isInsideToolsApp()).toBe(true);
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone) Version/26.1 Mobile/15E148 Safari/604.1" });
    expect(isInsideToolsApp()).toBe(false);
  });
});

describe("waveHeight", () => {
  it("stays between nothing and the full height", () => {
    expect(waveHeight(-1)).toBe(0);
    expect(waveHeight(0.25)).toBeCloseTo(0.65);
    expect(waveHeight(1)).toBe(1);
  });
});

describe("refusalReason", () => {
  it("says the reason in Portuguese and hides a bare status", () => {
    expect(refusalReason("the meeting was closed before the audio arrived")).toBe("A reunião fechou antes de o áudio chegar.");
    expect(refusalReason("status 500")).toBeNull();
    expect(refusalReason("Gravada com outra conta.")).toBe("Gravada com outra conta.");
  });
});
