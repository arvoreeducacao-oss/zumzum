import Link from "next/link";
import { AGENDA_DAY_RANGE, type TodayAgenda } from "@/lib/calendar/agenda";
import { type AgendaItem, isStillUpcoming } from "@/lib/calendar/agenda-items";
import { getPool } from "@/lib/db";
import { photosByEmail } from "@/lib/directory";
import { agendaDayParts, clockTime, startsInLabel } from "@/lib/format";
import { type AgendaViewer, agendaParticipants } from "@/lib/meeting-participants";
import { AgendaInvite } from "./AgendaInvite";
import { PeopleRow } from "./GroupFace";
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon } from "./icons";

const AGENDA_LIMIT = 4;

type AgendaPanelProps = { agenda: TodayAgenda; day: Date; offset: number; now: Date; viewer: AgendaViewer; inviteDismissed: boolean; following?: AgendaItem | null };

const SOON_MINUTES = 60;

function nextCardLabel(item: AgendaItem, now: Date, isTomorrow: boolean): string {
  if (isTomorrow) return `Amanhã, ${clockTime(item.startsAt)}`;
  const minutes = (Date.parse(item.startsAt) - now.getTime()) / 60000;
  return minutes < SOON_MINUTES ? startsInLabel(item.startsAt, now) : `Hoje, ${clockTime(item.startsAt)}`;
}

function dayHref(offset: number): string {
  return offset === 0 ? "/" : `/?dia=${offset}`;
}

function DayButton({ offset, label, el, children }: { offset: number; label: string; el: string; children: React.ReactNode }) {
  if (Math.abs(offset) > AGENDA_DAY_RANGE) {
    return (
      <button type="button" className="icon-btn" aria-label={label} data-el={el} disabled>
        {children}
      </button>
    );
  }
  return (
    <Link href={dayHref(offset)} className="icon-btn" aria-label={label} data-el={el} scroll={false}>
      {children}
    </Link>
  );
}

function emptyMessage(offset: number, hadMeetings: boolean): string {
  if (offset !== 0) return "Nenhuma reunião com chamada neste dia.";
  return hadMeetings ? "Mais nenhuma reunião com chamada hoje." : "Nenhuma reunião com chamada hoje.";
}

function preparationHref(eventId: string): string {
  return `/agenda/${encodeURIComponent(eventId)}`;
}

function NextMeetingCard({ item, label }: { item: AgendaItem; label: string }) {
  return (
    <Link href={preparationHref(item.id)} className="agenda-card" data-el="proxima-reuniao">
      <span className="agenda-card-icon" aria-hidden="true">
        <CalendarIcon />
      </span>
      <span className="agenda-card-text">
        <span className="q">{label}</span>
        <span className="t">{item.title}</span>
      </span>
      <ChevronRightIcon />
    </Link>
  );
}

export async function AgendaPanel({ agenda, day, offset, now, viewer, inviteDismissed, following = null }: AgendaPanelProps) {
  if (agenda.state === "unavailable") return null;
  if (agenda.state === "disconnected") return inviteDismissed ? null : <AgendaInvite />;
  const isToday = offset === 0;
  const items = agenda.state === "ready" ? agenda.items : [];
  const upcoming = isToday ? items.filter((item) => isStillUpcoming(item, now)) : items;
  const shown = upcoming.slice(0, AGENDA_LIMIT);
  const rest = upcoming.length - shown.length;
  const next = isToday ? shown[0] : undefined;
  const rows = next ? shown.slice(1) : shown;
  const photos = await photosByEmail(getPool(), [viewer.email, ...shown.flatMap((item) => item.attendees.map((person) => person.email))]);
  const date = agendaDayParts(day, now);

  const cardItem = isToday ? (upcoming[0] ?? following) : null;
  const card = cardItem ? <NextMeetingCard item={cardItem} label={nextCardLabel(cardItem, now, cardItem === following)} /> : null;

  return (
    <>
      {card}
      <section className="agenda" aria-label="Próximas reuniões" data-el="agenda">
        <div className="section-head">
          <b>Próximas reuniões</b>
          <span className="day-nav">
            {offset > 0 ? (
              <DayButton offset={offset - 1} label="Dia anterior" el="agenda-dia-anterior">
                <ChevronLeftIcon />
              </DayButton>
            ) : null}
            <DayButton offset={offset + 1} label="Próximo dia" el="agenda-proximo-dia">
              <ChevronRightIcon />
            </DayButton>
          </span>
        </div>
        <div className="agenda-panel">
          <div className="agenda-date" data-el="agenda-dia">
            <b>{date.day}</b>
            <span className="md">
              <span className="m">{date.month}</span>
              <span className="d">{date.label}</span>
            </span>
          </div>
          <div className="agenda-events">
            {agenda.state === "failed" ? (
              <p className="agenda-empty" role="status" data-el="agenda-falhou">
                Não consegui ler sua agenda agora. Recarregue a página em um minuto.
              </p>
            ) : shown.length === 0 ? (
              <p className="agenda-empty" data-el="agenda-vazia">
                {emptyMessage(offset, items.length > 0)}
              </p>
            ) : null}
            {next ? (
              <Link href={preparationHref(next.id)} className="agenda-next" data-el="agenda-proxima">
                <span className="tx">
                  <span className="rot">{startsInLabel(next.startsAt, now)}</span>
                  <span className="t">{next.title}</span>
                  <span className="q">
                    {clockTime(next.startsAt)} às {clockTime(next.endsAt)}
                  </span>
                </span>
                <PeopleRow people={agendaParticipants(next.attendees, viewer, photos)} />
              </Link>
            ) : null}
            {rows.map((item) => {
              const content = (
                <>
                  <span className="h">{clockTime(item.startsAt)}</span>
                  <span className="t">{item.title}</span>
                  <PeopleRow people={agendaParticipants(item.attendees, viewer, photos)} />
                </>
              );
              return (
                <Link key={item.id} href={preparationHref(item.id)} className="agenda-row" data-el="agenda-depois">
                  {content}
                </Link>
              );
            })}
            {rest > 0 ? (
              <span className="agenda-more" data-el="agenda-mais">
                +{rest} ao longo do dia
              </span>
            ) : null}
          </div>
        </div>
      </section>
    </>
  );
}
