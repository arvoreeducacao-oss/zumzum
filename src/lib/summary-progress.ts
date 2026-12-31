import type { Meeting } from "./meetings";

export type ProgressStepCode = "receive-audio" | "wait-call" | "transcribe" | "transcribe-shared" | "name-speakers" | "write-note";
export type ProgressStepState = "done" | "now" | "next";
export type ProgressStep = { step: ProgressStepCode; state: ProgressStepState };

type ProgressMeeting = Pick<Meeting, "state" | "source" | "endedReason" | "summaryStep" | "captureOf">;

export const SUMMARY_NOW_COPY: Record<ProgressStepCode, { title: string; detail: string }> = {
  "receive-audio": { title: "Recebendo o áudio do app", detail: "Deixe o app aberto até terminar" },
  "wait-call": { title: "Esperando a chamada acabar", detail: "Outra pessoa da empresa ainda está nesta chamada" },
  transcribe: { title: "Transcrevendo a reunião", detail: "O áudio vira texto, com as vozes separadas" },
  "transcribe-shared": { title: "Transcrevendo a chamada", detail: "Outra pessoa da chamada já está transcrevendo, e o mesmo texto serve para a sua nota" },
  "name-speakers": { title: "Identificando quem falou", detail: "Cada voz ganha o nome de quem falou" },
  "write-note": { title: "Escrevendo a nota", detail: "Resumo, decisões e tarefas a partir do que foi dito" },
};

export const SUMMARY_STEP_LABEL: Record<ProgressStepCode, string> = {
  "receive-audio": "Áudio do app",
  "wait-call": "Fim da chamada",
  transcribe: "Transcrição",
  "transcribe-shared": "Transcrição",
  "name-speakers": "Quem falou",
  "write-note": "Nota",
};

export function currentProgressStep(progress: ProgressStep[] | null): ProgressStepCode {
  return progress?.find((step) => step.state === "now")?.step ?? "write-note";
}

export function summaryNowCopy(progress: ProgressStep[] | null): { title: string; detail: string } {
  return SUMMARY_NOW_COPY[currentProgressStep(progress)];
}

const BEFORE_SUMMARY = new Set<ProgressStepCode>(["receive-audio", "wait-call"]);

function stepsFor(meeting: ProgressMeeting): ProgressStepCode[] {
  if (meeting.source === "granola") return ["write-note"];
  if (meeting.source === "captions") return ["name-speakers", "write-note"];
  if (meeting.source === "audio") return ["transcribe", "name-speakers", "write-note"];
  const shared = meeting.captureOf !== null;
  const waiting = meeting.endedReason === "waiting-capture";
  return ["receive-audio", ...(waiting || shared ? (["wait-call"] as const) : []), shared ? "transcribe-shared" : "transcribe", "name-speakers", "write-note"];
}

function currentStep(meeting: ProgressMeeting, steps: ProgressStepCode[]): ProgressStepCode {
  const firstOfSummary = steps.find((step) => !BEFORE_SUMMARY.has(step)) ?? "write-note";
  if (meeting.endedReason === "receiving-app-audio" && steps.includes("receive-audio")) return "receive-audio";
  if (meeting.endedReason === "waiting-capture") return meeting.captureOf === null ? "wait-call" : firstOfSummary;
  if (meeting.summaryStep === "transcribe") return firstOfSummary;
  if (meeting.summaryStep && steps.includes(meeting.summaryStep)) return meeting.summaryStep;
  return firstOfSummary;
}

export function summaryProgress(meeting: ProgressMeeting): ProgressStep[] | null {
  if (meeting.state !== "summarizing") return null;
  const steps = stepsFor(meeting);
  const now = steps.indexOf(currentStep(meeting, steps));
  return steps.map((step, index) => ({ step, state: index < now ? "done" : index === now ? "now" : "next" }));
}
