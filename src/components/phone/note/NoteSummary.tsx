import type { ReactNode } from "react";
import type { Thermometer } from "@/lib/notes/thermometer";
import { ThermometerBlock } from "../../ThermometerBlock";

type SummaryItem = { text: string; mine?: boolean };

type NoteSummaryProps = {
  summary: string;
  sections: { title: string; items: SummaryItem[] }[];
  thermometer?: Thermometer;
  textOf: (text: string) => ReactNode;
  children?: ReactNode;
};

export function NoteSummary({ summary, sections, thermometer, textOf, children }: NoteSummaryProps) {
  return (
    <div className="ph-text" data-el="nota-gerada">
      {summary ? <p data-el="uma-linha">{textOf(summary)}</p> : null}
      {thermometer ? <ThermometerBlock thermometer={thermometer} /> : null}
      {sections
        .filter((section) => section.items.length > 0)
        .map((section, sectionIndex) => (
          <section key={`${sectionIndex}-${section.title}`}>
            <h2>{section.title}</h2>
            <ul>
              {section.items.map((item, index) => (
                <li key={index}>
                  {textOf(item.text)}
                  {item.mine ? <span className="ph-dimmed"> (você)</span> : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
      {children}
    </div>
  );
}

const SKELETON_WIDTHS = ["96%", "88%", "92%", "54%"];

export function NoteTextSkeleton() {
  return (
    <div className="ph-text" aria-hidden="true">
      {SKELETON_WIDTHS.map((width) => (
        <span key={width} className="ph-sk" style={{ width, height: 14, marginBottom: 12 }} />
      ))}
    </div>
  );
}

export function NoteEmpty({ title, children, dataEl, action }: { title: string; children?: ReactNode; dataEl: string; action?: ReactNode }) {
  return (
    <div className="ph-none" data-el={dataEl}>
      <h2>{title}</h2>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}
