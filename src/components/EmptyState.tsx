import type { ReactNode } from "react";

type EmptyStateProps = {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  el?: string;
};

export function EmptyState({ icon, title, children, action, el }: EmptyStateProps) {
  return (
    <div className="empty-state" role="status" data-el={el}>
      <span className="empty-state-icon">{icon}</span>
      <p className="empty-state-title">{title}</p>
      {children ? <p className="empty-state-text">{children}</p> : null}
      {action ? <div className="empty-state-action">{action}</div> : null}
    </div>
  );
}
