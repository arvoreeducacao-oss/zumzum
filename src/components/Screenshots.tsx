"use client";

import { useState } from "react";
import { clockTime } from "@/lib/format";
import { splitPrintRefs } from "@/lib/notes/schema";
import { screenshotPlace, screenshotUrl, type MeetingScreenshot } from "@/lib/screenshot-placement";
import { InlineText } from "./InlineText";
import { Modal } from "./Modal";

type ThumbProps = { meetingId: string; screenshot: MeetingScreenshot; onOpen: (screenshot: MeetingScreenshot) => void };

export function ScreenshotThumb({ meetingId, screenshot, onOpen }: ThumbProps) {
  const time = clockTime(screenshot.at);
  const place = screenshotPlace(screenshot);
  return (
    <button type="button" className="shot" data-el="abrir-print" title={place ? `Abrir a print das ${time}, em ${place}` : `Abrir a print das ${time}`} onClick={() => onOpen(screenshot)}>
      <img src={screenshotUrl(meetingId, screenshot.id)} alt={`Print da tela às ${time}`} loading="lazy" decoding="async" />
      <span>Print · {time}</span>
      {screenshot.app ? <small>{screenshot.app}</small> : null}
    </button>
  );
}

type ViewerProps = { meetingId: string; screenshot: MeetingScreenshot | null; onClose: () => void };

export function ScreenshotViewer({ meetingId, screenshot, onClose }: ViewerProps) {
  if (!screenshot) return null;
  const time = clockTime(screenshot.at);
  const place = screenshotPlace(screenshot);
  return (
    <Modal title={`Print das ${time}`} description={place || undefined} dataEl="print-aberta" onClose={onClose} width={1100}>
      <img className="shot-full" src={screenshotUrl(meetingId, screenshot.id)} alt={`Print da tela às ${time}`} />
      <div className="row" style={{ justifyContent: "flex-end", marginTop: 12 }}>
        <button type="button" className="btn" data-el="fechar-print" onClick={onClose}>
          Fechar
        </button>
      </div>
    </Modal>
  );
}

type StripProps = { meetingId: string; screenshots: MeetingScreenshot[] };

export function ScreenshotStrip({ meetingId, screenshots }: StripProps) {
  const [open, setOpen] = useState<MeetingScreenshot | null>(null);
  if (screenshots.length === 0) return null;
  return (
    <section className="shots" data-el="prints-da-reuniao">
      <h3>{screenshots.length === 1 ? "1 print da reunião" : `${screenshots.length} prints da reunião`}</h3>
      <div className="shot-row">
        {screenshots.map((screenshot) => (
          <ScreenshotThumb key={screenshot.id} meetingId={meetingId} screenshot={screenshot} onOpen={setOpen} />
        ))}
      </div>
      <ScreenshotViewer meetingId={meetingId} screenshot={open} onClose={() => setOpen(null)} />
    </section>
  );
}

type NoteItemProps = {
  text: string;
  meetingId: string;
  prints: Record<string, string> | undefined;
  screenshots: MeetingScreenshot[];
  onOpen: (screenshot: MeetingScreenshot) => void;
};

export function NoteItemText({ text, meetingId, prints, screenshots, onOpen }: NoteItemProps) {
  return (
    <>
      {splitPrintRefs(text).map((piece, index) => {
        if (!piece.print) return <InlineText key={index} text={piece.text} />;
        const screenshot = screenshots.find((candidate) => candidate.id === prints?.[piece.print ?? ""]);
        if (!screenshot) return null;
        const time = clockTime(screenshot.at);
        return (
          <button key={index} type="button" className="shot-ref" data-el="print-da-nota" title={`Abrir a print das ${time}`} onClick={() => onOpen(screenshot)}>
            <img src={screenshotUrl(meetingId, screenshot.id)} alt="" loading="lazy" decoding="async" />
            {time}
          </button>
        );
      })}
    </>
  );
}
