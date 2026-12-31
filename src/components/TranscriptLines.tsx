"use client";

import { Fragment, useState } from "react";
import { clockTime, speakerLabel } from "@/lib/format";
import { resumeMarks } from "@/lib/resume-marks";
import { placeScreenshots, type MeetingScreenshot } from "@/lib/screenshot-placement";
import type { ClientLine } from "./meeting-types";
import { ScreenshotThumb, ScreenshotViewer } from "./Screenshots";

type Props = {
  lines: ClientLine[];
  liveKey?: string | null;
  focusKey?: string | null;
  onSpeakerClick?: (speaker: string) => void;
  meetingId?: string;
  screenshots?: MeetingScreenshot[];
  grouped?: boolean;
  resumedAt?: string[];
};

export type SpeakerBlock = { key: string; label: string; speaker: string; lines: { line: ClientLine; index: number }[] };

export function blocksOf(lines: ClientLine[], breaks: Map<number, string[]>): SpeakerBlock[] {
  const blocks: SpeakerBlock[] = [];
  lines.forEach((line, index) => {
    const label = speakerLabel(line);
    const last = blocks.at(-1);
    if (last && last.label === label && !breaks.has(index)) {
      last.lines.push({ line, index });
      return;
    }
    blocks.push({ key: line.key, label, speaker: line.speaker, lines: [{ line, index }] });
  });
  return blocks;
}

function ResumeMark({ label }: { label: string }) {
  return (
    <div className="resume-mark" role="separator" aria-label={label} data-el="retomada">
      <span>{label}</span>
    </div>
  );
}

export function TranscriptLines({ lines, liveKey, focusKey, onSpeakerClick, meetingId, screenshots = [], grouped = false, resumedAt = [] }: Props) {
  const [open, setOpen] = useState<MeetingScreenshot | null>(null);
  const marks = resumeMarks(lines, resumedAt);
  const marksBefore = (index: number) => (marks.get(index) ?? []).map((label, position) => <ResumeMark key={`retomada-${index}-${position}`} label={label} />);
  const placed = meetingId ? placeScreenshots(lines, screenshots) : new Map<number, MeetingScreenshot[]>();
  const shotsAfter = (index: number) =>
    meetingId && placed.has(index) ? (
      <div className="ln-shots">
        {(placed.get(index) ?? []).map((screenshot) => (
          <ScreenshotThumb key={screenshot.id} meetingId={meetingId} screenshot={screenshot} onOpen={setOpen} />
        ))}
      </div>
    ) : null;
  const speakerName = (speaker: string, label: string) =>
    onSpeakerClick && speaker ? (
      <button type="button" className="speaker" data-el="corrigir-quem-fala" title="Dizer quem é" onClick={() => onSpeakerClick(speaker)}>
        {label}
      </button>
    ) : (
      label
    );
  if (grouped) {
    return (
      <>
        {shotsAfter(-1)}
        {blocksOf(lines, marks).map((block) => (
          <Fragment key={block.key}>
            {marksBefore(block.lines[0]!.index)}
            <div className="said" data-el="fala">
              <div className="w">{speakerName(block.speaker, block.label)}</div>
              {block.lines.map(({ line, index }) => (
                <Fragment key={line.key}>
                  <p className={line.key === liveKey ? "live" : line.key === focusKey ? "focus" : undefined} data-line={line.key}>
                    {line.text}
                  </p>
                  {shotsAfter(index)}
                </Fragment>
              ))}
            </div>
          </Fragment>
        ))}
        {marksBefore(lines.length)}
        {meetingId ? <ScreenshotViewer meetingId={meetingId} screenshot={open} onClose={() => setOpen(null)} /> : null}
      </>
    );
  }
  return (
    <>
      {shotsAfter(-1)}
      {lines.map((line, index) => (
        <Fragment key={line.key}>
          {marksBefore(index)}
          <div className={line.key === liveKey ? "ln live" : "ln"}>
            <div className="w">
              {speakerName(line.speaker, speakerLabel(line))}
              <span>{line.key === liveKey ? "agora" : clockTime(line.at)}</span>
            </div>
            <p>{line.text}</p>
          </div>
          {shotsAfter(index)}
        </Fragment>
      ))}
      {marksBefore(lines.length)}
      {meetingId ? <ScreenshotViewer meetingId={meetingId} screenshot={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}
