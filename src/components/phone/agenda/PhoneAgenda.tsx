import type { ReactNode } from "react";
import { loadAgendaBetween } from "@/lib/calendar/agenda";
import { CALENDAR_PROBLEMS } from "@/lib/calendar/problems";
import { calendarSettings } from "@/lib/calendar/settings";
import { getPool } from "@/lib/db";
import { photosByEmail } from "@/lib/directory";
import { agendaRange, agendaWeeks } from "@/lib/phone-agenda";
import { recordedEventsOf } from "@/lib/recorded-events";
import type { User } from "@/lib/users";
import { PhoneBack } from "../note/NoteTopBar";
import { OfflineLine } from "../OfflineLine";
import { PhoneIcon } from "../PhoneIcon";
import { AgendaScreen } from "./AgendaScreen";
import { ReadAgendaAgain } from "./ReadAgendaAgain";

type AgendaWithoutProps = { title: string; text?: string; problem?: string | null; dataEl: string; children?: ReactNode };

function AgendaWithout({ title, text, problem = null, dataEl, children }: AgendaWithoutProps) {
  return (
    <main className="ph-page ph-push" data-el="agenda">
      <header className="ph-nav">
        <PhoneBack href="/" label="Voltar" />
        <h1>Agenda</h1>
      </header>
      <OfflineLine />
      <div className="ph-empty" data-el={dataEl}>
        <PhoneIcon name="calendar-blank" size={44} />
        <h2>{title}</h2>
        {text ? <p>{text}</p> : null}
        {problem ? (
          <p className="ph-problem" role="alert" data-el="agenda-erro">
            {problem}
          </p>
        ) : null}
        {children}
      </div>
    </main>
  );
}

export async function PhoneAgenda({ user, problem }: { user: User; problem: string | null }) {
  const pool = getPool();
  const settings = calendarSettings();
  const now = new Date();
  const agenda = await loadAgendaBetween(pool, user.id, settings, agendaRange(now), now);
  const explained = problem ? (CALENDAR_PROBLEMS[problem] ?? null) : null;
  if (agenda.state === "unavailable") return <AgendaWithout title="A agenda não está disponível" text={CALENDAR_PROBLEMS.indisponivel} dataEl="agenda-indisponivel" />;
  if (agenda.state === "disconnected") {
    return (
      <AgendaWithout title="Sua agenda não está ligada" text="Com ela, as suas reuniões aparecem aqui, e você entra em cada uma com um toque. O ZumZum só lê os eventos." problem={explained} dataEl="agenda-desligada">
        <a href="/api/calendar/connect" className="ph-bt w" data-el="agenda-conectar">
          Ligar a agenda
        </a>
      </AgendaWithout>
    );
  }
  if (agenda.state === "failed") {
    return (
      <AgendaWithout title="Não consegui ler sua agenda agora" text="O Google não respondeu. Tente de novo em um minuto." dataEl="agenda-falhou">
        <ReadAgendaAgain />
      </AgendaWithout>
    );
  }
  const viewer = { id: user.id, email: user.email, name: user.name };
  const [photos, recorded] = await Promise.all([
    photosByEmail(pool, agenda.items.flatMap((item) => item.attendees.map((person) => person.email))),
    recordedEventsOf(
      pool,
      viewer,
      agenda.items.filter((item) => Date.parse(item.startsAt) <= now.getTime()).map((item) => item.id),
      now,
    ),
  ]);
  return <AgendaScreen weeks={agendaWeeks(agenda.items, now, photos, recorded)} serverNow={now.toISOString()} problem={explained} />;
}
