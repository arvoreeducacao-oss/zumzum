import { KEY_WAITING_HEADING } from "@/lib/sealed-view";
import { peopleLine, type PhoneRow, type RowHit, summaryLine, taskCountLabel } from "@/lib/phone-row";
import { Highlight } from "../Highlight";
import { PhoneDuoFace } from "./PhoneFaces";
import type { PreviewState } from "./SealedPreviews";

export function MeetingRowContent({ row, preview, hit = null }: { row: PhoneRow; preview: PreviewState | null; hit?: RowHit | null }) {
  const opening = preview?.state === "opening";
  const people = peopleLine(row.people);
  const line = summaryLine(row.summary);
  const status = row.status ?? (preview?.state === "locked" ? { tone: "off", text: KEY_WAITING_HEADING } : null);
  return (
    <>
      <PhoneDuoFace people={row.people} />
      <span className="ph-grow">
        <span className="t">
          {opening ? <span className="ph-sk ph-grow" style={{ height: 15, maxWidth: 190 }} /> : <b className={hit && !hit.snippet ? "whole" : "ph-cut"}>{hit ? <Highlight text={row.title} query={hit.query} /> : row.title}</b>}
          {opening ? <span className="ph-grow" /> : null}
          <i className="ph-num">{hit ? row.shortDay : row.time}</i>
        </span>
        <span className="u ph-cut">{hit?.speaker || [row.duration, people].filter(Boolean).join(" · ")}</span>
        {opening ? (
          <span className="v">
            <span className="ph-sk" style={{ height: 13, width: 220 }} />
          </span>
        ) : hit?.snippet ? (
          <span className="hit">
            <Highlight text={hit.snippet} query={hit.query} />
          </span>
        ) : status ? (
          <span className="v">
            <i className={`ph-dot ${status.tone}`} aria-hidden="true" />
            <span className="ph-cut">{status.text}</span>
          </span>
        ) : line || row.openTasks > 0 ? (
          <span className="v">
            <span className="ph-cut">{line}</span>
            {row.openTasks > 0 ? <span className="ph-tag">{taskCountLabel(row.openTasks)}</span> : null}
          </span>
        ) : null}
      </span>
    </>
  );
}
