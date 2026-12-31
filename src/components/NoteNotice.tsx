import type { ReactNode } from "react";

export type NoticeTone = "warn" | "error" | "ok" | "info";

const TONE_CLASS: Record<NoticeTone, string> = { warn: "notice", error: "notice r", ok: "notice g", info: "notice i" };

type NoteNoticeProps = {
  tone: NoticeTone;
  title: string;
  detail?: string | null;
  icon?: ReactNode;
  action?: ReactNode;
  dataEl?: string;
  role?: "alert" | "status";
  kind?: string;
  className?: string;
  children?: ReactNode;
};

export function NoteNotice({ tone, title, detail, icon, action, dataEl, role, kind, className, children }: NoteNoticeProps) {
  const toned = icon ? `${TONE_CLASS[tone]} own-icon` : TONE_CLASS[tone];
  const classes = className ? `${toned} ${className}` : toned;
  return (
    <div className={classes} role={role} data-el={dataEl} data-kind={kind}>
      {icon ? (
        <span className="notice-icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="notice-text">
        <b>{title}</b>
        {detail ? <span>{detail}</span> : null}
        {children}
      </span>
      {action}
    </div>
  );
}

export function ThinkingDots() {
  return (
    <span className="dots">
      <i />
      <i />
      <i />
    </span>
  );
}

export function RecordingDot() {
  return <span className="rec-dot" />;
}

export function withoutFinalPeriod(text: string): string {
  return text.trim().replace(/\.$/, "");
}
