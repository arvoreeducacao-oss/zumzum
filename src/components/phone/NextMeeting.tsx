"use client";

import Link from "next/link";
import { useEffect } from "react";
import { clockTime, startsInLabel } from "@/lib/format";
import { haptic } from "@/lib/haptics";
import type { PhonePerson } from "@/lib/phone-row";
import { PhoneFaceRow } from "./PhoneFaces";
import { openingWith } from "./opening";
import { PhoneIcon } from "./PhoneIcon";
import { usePhoneRecorder } from "./recording/PhoneRecorder";
import { useNow } from "./use-now";
import { useOfflineSince } from "./use-offline";

export type PhoneNextMeeting = { id: string; title: string; startsAt: string; endsAt: string; joinUrl: string; people: PhonePerson[]; guests: PhonePerson[] | null; isTomorrow: boolean };

const JOIN_WINDOW_MS = 60 * 60 * 1000;
const TICK_MS = 20_000;

export function agendaEventHref(eventId: string): string {
  return `/agenda/${encodeURIComponent(eventId)}`;
}

function startsIn(startsAt: string, now: Date): string {
  const label = startsInLabel(startsAt, now);
  return label === "Agora" ? "agora" : label.replace(/^Em/, "em");
}

export function NextMeeting({ meeting, serverNow }: { meeting: PhoneNextMeeting; serverNow: string }) {
  const now = useNow(serverNow, TICK_MS);
  const offline = useOfflineSince() !== null;
  const { offerNearby } = usePhoneRecorder();
  const { id, title, startsAt, endsAt, joinUrl, guests } = meeting;
  const href = agendaEventHref(id);
  useEffect(() => {
    offerNearby({ id, title, startsAt, endsAt });
    return () => offerNearby(null);
  }, [offerNearby, id, title, startsAt, endsAt]);
  const span = `${clockTime(meeting.startsAt)} às ${clockTime(meeting.endsAt)}`;
  const joins = !offline && !meeting.isTomorrow && Date.parse(meeting.startsAt) - now.getTime() <= JOIN_WINDOW_MS;
  return (
    <section className="ph-next" data-el="proxima-reuniao">
      <Link href={href} className="t" onClick={() => openingWith(href, { meeting: { title, startsAt, endsAt, joinUrl, guests } })}>
        {meeting.title}
      </Link>
      <p className="m ph-num">
        {meeting.isTomorrow ? (
          <>
            <b>Amanhã</b>, {span}
          </>
        ) : (
          <>
            {span} · <b>{startsIn(meeting.startsAt, now)}</b>
          </>
        )}
      </p>
      {joins ? (
        <div className="r">
          <PhoneFaceRow people={meeting.people} />
          <a href={meeting.joinUrl} target="_blank" rel="noopener noreferrer" className="ph-go" data-el="entrar" onClick={() => haptic("tap")}>
            <PhoneIcon name="video-camera-fill" size={20} />
            Entrar
          </a>
        </div>
      ) : null}
    </section>
  );
}
