"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { haptic } from "@/lib/haptics";
import { type AgendaDay, type AgendaEntry, agendaMoments, type AgendaWeek, DAY_PARAM, dayFromOffset } from "@/lib/phone-agenda";
import { agendaEventHref, NextMeeting } from "../NextMeeting";
import { PhoneBack } from "../note/NoteTopBar";
import { OfflineLine } from "../OfflineLine";
import { openingWith } from "../opening";
import { useFreshOnReturn } from "../use-back";
import { useNow } from "../use-now";
import { WeekStrip } from "./WeekStrip";

const TICK_MS = 20_000;

function keepDay(offset: number): void {
  const url = new URL(window.location.href);
  if (offset === 0) url.searchParams.delete(DAY_PARAM);
  else url.searchParams.set(DAY_PARAM, String(offset));
  url.searchParams.delete("erro");
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
}

function Slot({ entry }: { entry: AgendaEntry }) {
  const { recorded, title, startsAt, endsAt, joinUrl, guests } = entry;
  const href = recorded ? `/n/${recorded.meetingId}` : agendaEventHref(entry.id);
  return (
    <li className="ph-slot">
      <Link href={href} data-el="reuniao-da-agenda" onClick={() => (recorded ? undefined : openingWith(href, { meeting: { title, startsAt, endsAt, joinUrl, guests } }))}>
        <span className="at ph-num">
          {entry.start}
          <small>{entry.length}</small>
        </span>
        <span className="ph-grow">
          <b className="ph-cut">{entry.title}</b>
          {recorded ? (
            <small>
              <i className={`ph-dot ${recorded.status?.tone ?? "good"}`} aria-hidden="true" />
              {recorded.status?.text ?? "Gravada"}
            </small>
          ) : (
            <small>{entry.where}</small>
          )}
        </span>
      </Link>
    </li>
  );
}

function Slots({ title, entries }: { title: string; entries: AgendaEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <section aria-label={title}>
      <div className="ph-sec">
        <h2>{title}</h2>
      </div>
      <ul>
        {entries.map((entry) => (
          <Slot key={entry.id} entry={entry} />
        ))}
      </ul>
    </section>
  );
}

function Cards({ title, entries, serverNow }: { title: string; entries: AgendaEntry[]; serverNow: string }) {
  if (entries.length === 0) return null;
  return (
    <section aria-label={title}>
      <div className="ph-sec">
        <h2>{title}</h2>
      </div>
      {entries.map((entry) => (
        <NextMeeting key={entry.id} meeting={{ ...entry, isTomorrow: false }} serverNow={serverNow} />
      ))}
    </section>
  );
}

function Today({ entries, serverNow }: { entries: AgendaEntry[]; serverNow: string }) {
  const now = useNow(serverNow, TICK_MS);
  const moments = agendaMoments(entries, now);
  return (
    <>
      <Cards title="Agora" entries={moments.now} serverNow={serverNow} />
      <Cards title="A seguir" entries={moments.next ? [moments.next] : []} serverNow={serverNow} />
      <Slots title="Mais tarde" entries={moments.later} />
      {moments.now.length === 0 && moments.next === null ? <NoMeetings text={moments.past.length > 0 ? "Nenhuma outra reunião com chamada hoje." : "Nenhuma reunião com chamada hoje."} /> : null}
      <Slots title="Já foi" entries={moments.past} />
    </>
  );
}

function NoMeetings({ text }: { text: string }) {
  return (
    <p className="ph-quiet none" data-el="agenda-vazia">
      {text}
    </p>
  );
}

function OtherDay({ day }: { day: AgendaDay }) {
  if (day.entries.length > 0) return <Slots title={day.label} entries={day.entries} />;
  return (
    <section aria-label={day.label}>
      <div className="ph-sec">
        <h2>{day.label}</h2>
      </div>
      <NoMeetings text="Nenhuma reunião com chamada neste dia." />
    </section>
  );
}

export function AgendaScreen({ weeks, serverNow, problem }: { weeks: AgendaWeek[]; serverNow: string; problem: string | null }) {
  useFreshOnReturn();
  const asked = useSearchParams().get(DAY_PARAM);
  const [offset, setOffset] = useState<string | null>(asked);
  const day = dayFromOffset(weeks, offset);
  if (!day) return null;

  const select = (next: AgendaDay, from: "tap" | "swipe") => {
    if (next.offset === day.offset) return;
    haptic(from === "tap" ? "tap" : "pick");
    setOffset(String(next.offset));
    keepDay(next.offset);
  };
  const today = dayFromOffset(weeks, null);

  return (
    <main className="ph-page ph-push agenda" data-el="agenda">
      <header className="ph-nav">
        <PhoneBack href="/" label="Voltar" />
        <h1>Agenda</h1>
        {today && day.offset !== 0 ? (
          <div className="ph-pill ph-glass">
            <button type="button" className="ph-word" data-el="ir-para-hoje" onClick={() => select(today, "tap")}>
              Hoje
            </button>
          </div>
        ) : null}
      </header>
      <OfflineLine />
      {problem ? (
        <p className="ph-problem" role="alert" data-el="agenda-erro">
          {problem}
        </p>
      ) : null}
      <WeekStrip weeks={weeks} selected={day} onSelect={select} />
      <div key={day.key} className="ph-panel">
        {day.offset === 0 ? <Today entries={day.entries} serverNow={serverNow} /> : <OtherDay day={day} />}
      </div>
    </main>
  );
}
