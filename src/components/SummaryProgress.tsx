import { currentProgressStep, SUMMARY_STEP_LABEL, summaryNowCopy, type ProgressStep } from "@/lib/summary-progress";
import { NoteNotice, ThinkingDots } from "./NoteNotice";

export const SUMMARY_ARRIVES_ALONE = "A nota aparece aqui sozinha quando ficar pronta.";
export const TRANSCRIPT_ARRIVES_ALONE = "A transcrição aparece aqui sozinha quando ficar pronta.";

function ProgressStepList({ progress }: { progress: ProgressStep[] }) {
  return (
    <ol className="progress-steps" data-el="etapas-da-nota">
      {progress.map((step) => (
        <li key={step.step} className={step.state} data-step={step.step} aria-current={step.state === "now" ? "step" : undefined}>
          <span className="progress-mark" aria-hidden="true" />
          {SUMMARY_STEP_LABEL[step.step]}
          <span className="sr-only">{step.state === "done" ? " (feito)" : step.state === "now" ? " (agora)" : " (depois)"}</span>
        </li>
      ))}
    </ol>
  );
}

export function SummaryProgressNotice({ progress, foot = SUMMARY_ARRIVES_ALONE }: { progress: ProgressStep[] | null; foot?: string }) {
  const now = summaryNowCopy(progress);
  return (
    <NoteNotice tone="warn" role="status" dataEl="aviso-etapas-da-nota" kind={currentProgressStep(progress)} icon={<ThinkingDots />} title={now.title} detail={now.detail}>
      {progress && progress.length > 1 ? <ProgressStepList progress={progress} /> : null}
      <span className="progress-foot">{foot}</span>
    </NoteNotice>
  );
}
