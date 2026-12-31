export type SummaryFailureCopy = { kind: "audio-pending" | "no-speech" | "generic"; title: string; detail: string; short: string };

const AUDIO_PENDING: SummaryFailureCopy = {
  kind: "audio-pending",
  title: "Parte do áudio ainda não virou texto",
  detail: "O som está guardado, nada se perdeu",
  short: "O som ainda não virou texto. O áudio está guardado",
};

const NO_SPEECH: SummaryFailureCopy = {
  kind: "no-speech",
  title: "Não encontrei nenhuma fala nesta gravação",
  detail: "Antes da próxima, confira se o microfone ou o som da reunião está ligado",
  short: "Não encontrei nenhuma fala nesta gravação",
};

const GENERIC: SummaryFailureCopy = {
  kind: "generic",
  title: "Não consegui montar o resumo",
  detail: "A transcrição está completa, nada se perdeu",
  short: "Não consegui montar o resumo. A transcrição está salva",
};

export function summaryFailureCopy(input: {
  summaryError: string | null;
  source: "captions" | "audio" | "app" | "granola";
  pendingChunks: number | null;
}): SummaryFailureCopy {
  if (input.summaryError === "audio-pending") return AUDIO_PENDING;
  const pending = input.pendingChunks;
  if (input.summaryError === "no-speech") return pending !== null && pending > 0 ? AUDIO_PENDING : NO_SPEECH;
  if (input.summaryError === "empty" && input.source === "audio") return pending === null || pending > 0 ? AUDIO_PENDING : NO_SPEECH;
  return GENERIC;
}
