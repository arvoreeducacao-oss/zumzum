"use client";

import { Fragment, type ReactNode, useEffect, useState } from "react";
import { initialsOf } from "@/lib/faces";
import { clockTime } from "@/lib/format";
import type { NoteParticipant } from "@/lib/meeting-participants";
import { namesMatch } from "@/lib/person-names";
import type { PhonePerson } from "@/lib/phone-row";
import { resumeMarks } from "@/lib/resume-marks";
import { type MeetingScreenshot, placeScreenshots } from "@/lib/screenshot-placement";
import type { ClientLine, ClientSpeaker } from "../../meeting-types";
import { ScreenshotThumb, ScreenshotViewer } from "../../Screenshots";
import { blocksOf } from "../../TranscriptLines";
import { PhoneFace } from "../PhoneFaces";

type NoteTranscriptProps = {
  meetingId: string;
  lines: ClientLine[];
  people: NoteParticipant[];
  resumedAt?: string[];
  screenshots?: MeetingScreenshot[];
  focusKey?: string | null;
  naming?: { speakers: ClientSpeaker[]; onPick: (speaker: string) => void; onVoices: () => void } | null;
  children?: ReactNode;
};

const NO_SCREENSHOTS: MeetingScreenshot[] = [];

function faceOf(speaker: string, people: NoteParticipant[]): PhonePerson {
  const known = people.find((person) => namesMatch(person.name, speaker));
  return known ?? { name: speaker, initials: initialsOf(speaker), photoUrl: null, isViewer: false };
}

function NamingLine({ speakers, onPick, onVoices }: { speakers: ClientSpeaker[]; onPick: (speaker: string) => void; onVoices: () => void }) {
  if (speakers.length === 0) return null;
  const unnamed = speakers.filter((speaker) => speaker.anonymous && !speaker.confirmed);
  const [only] = unnamed;
  const text = unnamed.length === 0 ? (speakers.length === 1 ? "1 pessoa falou" : `${speakers.length} pessoas falaram`) : unnamed.length === 1 ? "Uma voz sem nome" : `${unnamed.length} vozes sem nome`;
  return (
    <div className="ph-group quiet" data-el="vozes-sem-nome">
      <span className="ph-grow">{text}</span>
      <button type="button" className="ph-chip" data-el="dar-nome" onClick={() => (only && unnamed.length === 1 ? onPick(only.speaker) : onVoices())}>
        <span>{unnamed.length === 0 ? "Corrigir nomes" : "Dar nome"}</span>
      </button>
    </div>
  );
}

export function NoteTranscript({ meetingId, lines, people, resumedAt = [], screenshots = NO_SCREENSHOTS, focusKey = null, naming = null, children }: NoteTranscriptProps) {
  const [open, setOpen] = useState<MeetingScreenshot | null>(null);
  const marks = resumeMarks(lines, resumedAt);
  const placed = placeScreenshots(lines, screenshots);

  useEffect(() => {
    if (!focusKey) return;
    const frame = requestAnimationFrame(() => {
      document.querySelector(`[data-line="${CSS.escape(focusKey)}"]`)?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusKey]);

  const marksBefore = (index: number) =>
    (marks.get(index) ?? []).map((label, position) => (
      <p key={`${index}-${position}`} className="ph-resumed" data-el="retomada">
        {label}
      </p>
    ));
  const shotsAfter = (index: number) => {
    const shots = placed.get(index);
    return shots ? (
      <div className="ph-shots" data-scrolls>
        {shots.map((screenshot) => (
          <ScreenshotThumb key={screenshot.id} meetingId={meetingId} screenshot={screenshot} onOpen={setOpen} />
        ))}
      </div>
    ) : null;
  };

  return (
    <div data-el="transcricao">
      {naming ? <NamingLine {...naming} /> : null}
      {children}
      {shotsAfter(-1)}
      {blocksOf(lines, marks).map((block) => {
        const first = block.lines[0];
        if (!first) return null;
        const name = (
          <>
            <PhoneFace person={faceOf(block.label, people)} />
            <span className="ph-cut">{block.label}</span>
          </>
        );
        return (
          <Fragment key={block.key}>
            {marksBefore(first.index)}
            <article className={block.lines.some(({ line }) => line.key === focusKey) ? "ph-said now" : "ph-said"} data-el="fala">
              <h3>
                {naming && block.speaker ? (
                  <button type="button" aria-label={`Dizer quem é ${block.label}`} data-el="corrigir-quem-fala" onClick={() => naming.onPick(block.speaker)}>
                    {name}
                  </button>
                ) : (
                  name
                )}
                <time className="ph-num" dateTime={first.line.at}>
                  {clockTime(first.line.at)}
                </time>
              </h3>
              {block.lines.map(({ line, index }) => (
                <Fragment key={line.key}>
                  <p data-line={line.key}>{line.text}</p>
                  {shotsAfter(index)}
                </Fragment>
              ))}
            </article>
          </Fragment>
        );
      })}
      {marksBefore(lines.length)}
      <ScreenshotViewer meetingId={meetingId} screenshot={open} onClose={() => setOpen(null)} />
    </div>
  );
}
