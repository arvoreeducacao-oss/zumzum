type BarProps = { width: number | string; height?: number };

function Bar({ width, height = 11 }: BarProps) {
  return <span className="skeleton" style={{ width, height }} />;
}

export function SkeletonTop() {
  return (
    <div className="top skeleton-top" aria-hidden="true">
      <Bar width={64} height={14} />
      <span className="sp" />
      <Bar width={130} height={34} />
    </div>
  );
}

export function SkeletonHeading({ title = 240 }: { title?: number }) {
  return (
    <div className="skeleton-heading">
      <Bar width={title} height={30} />
      <Bar width={360} height={12} />
    </div>
  );
}

export function SkeletonList({ rows = 6 }: { rows?: number }) {
  return (
    <div className="skeleton-list" aria-hidden="true">
      <Bar width={130} height={11} />
      {Array.from({ length: rows }, (_, index) => (
        <div className="skeleton-row" key={index}>
          <span className="skeleton skeleton-icon" />
          <div className="skeleton-lines">
            <Bar width={[300, 200, 260][index % 3]!} />
            <Bar width={[220, 310, 180][index % 3]!} height={9} />
          </div>
          <Bar width={74} height={9} />
        </div>
      ))}
    </div>
  );
}

export function SkeletonLines({ rows = 5 }: { rows?: number }) {
  return (
    <div className="skeleton-lines skeleton-block" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <Bar key={index} width={["92%", "78%", "86%", "64%", "90%"][index % 5]!} height={12} />
      ))}
    </div>
  );
}

export function SkeletonNote() {
  return (
    <div className="skeleton-note" aria-hidden="true">
      <Bar width="66%" height={30} />
      <div className="skeleton-chips">
        <Bar width={110} height={22} />
        <Bar width={150} height={22} />
        <Bar width={80} height={22} />
      </div>
      <div className="skeleton-chips">
        <Bar width={54} height={12} />
        <Bar width={84} height={12} />
      </div>
      <SkeletonLines rows={5} />
      <Bar width={150} height={14} />
      <SkeletonLines rows={3} />
    </div>
  );
}

export function SkeletonPage({ children, title, top = true, narrow = false }: { children: React.ReactNode; title?: number; top?: boolean; narrow?: boolean }) {
  return (
    <main className="main" aria-busy="true">
      <span className="sr-only" role="status">
        Carregando
      </span>
      {top ? <SkeletonTop /> : null}
      <div className="body">
        <div className={narrow ? "col narrow" : "col"}>
          <SkeletonHeading title={title} />
          {children}
        </div>
      </div>
    </main>
  );
}
