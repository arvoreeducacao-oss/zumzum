export type AppRecording = { id: string; meetingId: string | null; title?: string | null; startedAt: number; recordedMs: number; closed: boolean; refused: string | null };

export type AppRecorderView = {
  state: "idle" | "recording" | "paused";
  current: AppRecording | null;
  runningSince: number | null;
  muted: boolean;
  offline: boolean;
  waiting: AppRecording[];
  delivered: { meetingId: string } | null;
};

export type StartOutcome = "started" | "canceled" | "signed-out" | "unsupported" | "not-allowed" | "no-key" | "offline" | "failed";
export type StartProblem = Exclude<StartOutcome, "started" | "canceled">;

export type AppRecorder = {
  version: number;
  taken: boolean;
  view: AppRecorderView | null;
  take: (draws: { problems: boolean }) => void;
  start: (asked?: { again: boolean }) => Promise<StartOutcome>;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  retry: (id: string) => void;
  discard: (id: string) => void;
  openSettings: () => void;
};

type AppWindow = Window & { toolsAppRecorder?: AppRecorder };

const KNOWN_VERSION = 1;
const READY = "toolsapprecorderready";
const CHANGED = "toolsapprecorder";
const LEVEL = "toolsapprecorderlevel";
const PROBLEM = "toolsapprecorderproblem";
const PROBLEMS: ReadonlySet<unknown> = new Set<StartProblem>(["signed-out", "unsupported", "not-allowed", "no-key", "offline", "failed"]);
const LEVEL_GAIN = 1.3;

export const IDLE_APP_RECORDER: AppRecorderView = { state: "idle", current: null, runningSince: null, muted: false, offline: false, waiting: [], delivered: null };

export function appRecorder(): AppRecorder | null {
  if (typeof window === "undefined") return null;
  const found = (window as AppWindow).toolsAppRecorder;
  return found?.version === KNOWN_VERSION ? found : null;
}

export const isToolsAppUserAgent = (userAgent: string): boolean => /\w+Tools\//.test(userAgent);

export function isInsideToolsApp(): boolean {
  return typeof navigator !== "undefined" && isToolsAppUserAgent(navigator.userAgent);
}

export function takeAppRecorder(): void {
  const recorder = appRecorder();
  if (recorder && !recorder.taken) recorder.take({ problems: true });
}

export function appRecorderView(): AppRecorderView | null {
  const recorder = appRecorder();
  return recorder?.taken ? (recorder.view ?? IDLE_APP_RECORDER) : null;
}

export function followAppRecorder(notify: () => void): () => void {
  const arrive = () => {
    takeAppRecorder();
    notify();
  };
  window.addEventListener(READY, arrive);
  window.addEventListener(CHANGED, notify);
  arrive();
  return () => {
    window.removeEventListener(READY, arrive);
    window.removeEventListener(CHANGED, notify);
  };
}

export function waveHeight(level: number): number {
  return Math.min(Math.sqrt(Math.max(level, 0)) * LEVEL_GAIN, 1);
}

export function followAppLevel(onLevel: (level: number) => void): () => void {
  const hear = (event: Event) => {
    const level = (event as CustomEvent<unknown>).detail;
    if (typeof level === "number") onLevel(level);
  };
  window.addEventListener(LEVEL, hear);
  return () => window.removeEventListener(LEVEL, hear);
}

export function followStartProblem(onProblem: (problem: StartProblem) => void): () => void {
  const hear = (event: Event) => {
    const problem = (event as CustomEvent<unknown>).detail;
    onProblem(PROBLEMS.has(problem) ? (problem as StartProblem) : "failed");
  };
  window.addEventListener(PROBLEM, hear);
  return () => window.removeEventListener(PROBLEM, hear);
}

const CLOSED_TOO_SOON = "the meeting was closed before the audio arrived";

export function refusalReason(refused: string): string | null {
  if (refused === CLOSED_TOO_SOON) return "A reunião fechou antes de o áudio chegar.";
  return /^status \d+$/.test(refused) ? null : refused;
}
