import type { ReactNode } from "react";

export type TrailStep = { label: string; state: "done" | "now" | "next" };
export type NoteCardTone = "info" | "warn" | "bad" | "good";

type NoteCardProps = { title: string; detail?: string | null; foot?: string | null; tone: NoteCardTone; trail?: TrailStep[] | null; role?: "status" | "alert"; dataEl: string; children?: ReactNode };

const FILL: Record<NoteCardTone, string> = { info: "60%", warn: "12%", bad: "60%", good: "100%" };

function trailLabel(trail: TrailStep[]): string {
  const now = trail.findIndex((step) => step.state === "now");
  const current = trail[now];
  return current ? `${current.label}, passo ${now + 1} de ${trail.length}` : "";
}

function asSentence(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

export function NoteCard({ title, detail, foot, tone, trail, role = "status", dataEl, children }: NoteCardProps) {
  return (
    <section className={`ph-card ${tone}`} role={role} data-el={dataEl}>
      <h2>
        {trail ? null : <i className={`ph-dot ${tone}`} aria-hidden="true" />}
        {title}
      </h2>
      {detail ? <p>{asSentence(detail)}</p> : null}
      {foot ? <p>{asSentence(foot)}</p> : null}
      {trail && trail.length > 1 ? (
        <div className="ph-trail" role="img" aria-label={trailLabel(trail)} style={{ "--w": FILL[tone] } as React.CSSProperties}>
          {trail.map((step) => (
            <span key={step.label} className={step.state}>
              {step.label}
            </span>
          ))}
        </div>
      ) : null}
      {children}
    </section>
  );
}
