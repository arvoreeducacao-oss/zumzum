import { cookies } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";
import { isAdmin } from "@/lib/admin";
import { aiKeyNeedsAttention } from "@/lib/ai-key-labels";
import { loadAiKeyStatus } from "@/lib/ai-keys";
import { agendaDay, loadAgendaForDay } from "@/lib/calendar/agenda";
import { type AgendaItem, isStillUpcoming } from "@/lib/calendar/agenda-items";
import { readConnection } from "@/lib/calendar/connections";
import { calendarSettings } from "@/lib/calendar/settings";
import { getPool } from "@/lib/db";
import { photosByEmail } from "@/lib/directory";
import { usesElevenLabs } from "@/lib/elevenlabs";
import { granolaSealKey } from "@/lib/granola/auth";
import { loadGranolaImport } from "@/lib/granola/imports";
import { granolaHomeNotice } from "@/lib/granola/labels";
import { initialsOf } from "@/lib/identity";
import { listMeetingMatchesForViewer } from "@/lib/meetings";
import { phoneRowsOf } from "@/lib/phone-rows";
import { hasDismissedGranolaNotice } from "@/lib/preferences";
import type { User } from "@/lib/users";
import { hasActiveDevice } from "@/lib/users";
import { AGENDA_INVITE_COOKIE } from "../AgendaInvite";
import { WelcomeTour } from "../WelcomeTour";
import { HomeCards } from "./HomeCards";
import { NextMeeting } from "./NextMeeting";
import { OfflineLine } from "./OfflineLine";
import { PhoneHomeHeader } from "./PhoneHeader";
import { PhoneIcon } from "./PhoneIcon";
import { PhoneMeetings } from "./PhoneMeetings";
import { PhoneRecordButton } from "./PhoneRecord";
import { NextMeetingSkeleton } from "./PhoneSkeleton";

const AGENDA_HREF = "/agenda";

function NextHeading() {
  return (
    <div className="ph-sec">
      <h2>A seguir</h2>
      <Link href={AGENDA_HREF} data-el="abrir-agenda">
        Agenda
        <PhoneIcon name="caret-right" size={14} />
      </Link>
    </div>
  );
}

async function nextOf(userId: string, now: Date): Promise<{ item: AgendaItem; isTomorrow: boolean } | "none" | "failed"> {
  const pool = getPool();
  const settings = calendarSettings();
  const today = await loadAgendaForDay(pool, userId, settings, now, now);
  if (today.state !== "ready") return "failed";
  const item = today.items.find((candidate) => isStillUpcoming(candidate, now));
  if (item) return { item, isTomorrow: false };
  const tomorrow = await loadAgendaForDay(pool, userId, settings, agendaDay(now, 1), now);
  const first = tomorrow.state === "ready" ? tomorrow.items[0] : undefined;
  return first ? { item: first, isTomorrow: true } : "none";
}

async function NextFromAgenda({ userId, now }: { userId: string; now: Date }) {
  const next = await nextOf(userId, now);
  if (next === "failed") {
    return (
      <p className="ph-quiet" role="status" data-el="agenda-falhou">
        Não consegui ler sua agenda agora.
      </p>
    );
  }
  if (next === "none") {
    return (
      <p className="ph-quiet" data-el="agenda-vazia">
        Nenhuma reunião com chamada até amanhã.
      </p>
    );
  }
  const { item, isTomorrow } = next;
  const photos = await photosByEmail(getPool(), item.attendees.map((person) => person.email));
  const people = item.attendees.map((person) => ({ name: person.name, initials: initialsOf(person.name), photoUrl: photos.get(person.email) ?? null, isViewer: false }));
  return <NextMeeting meeting={{ id: item.id, title: item.title, startsAt: item.startsAt, endsAt: item.endsAt, joinUrl: item.joinUrl, people, guests: people, isTomorrow }} serverNow={now.toISOString()} />;
}

export async function PhoneHome({ user, showsTour }: { user: User; showsTour: boolean }) {
  const pool = getPool();
  const viewer = { id: user.id, email: user.email, name: user.name };
  const now = new Date();
  const hasAgenda = calendarSettings() !== null;
  const offersGranola = granolaSealKey() !== null;
  const [listed, connection, aiKey, granolaDismissed, granolaImport, cookieJar] = await Promise.all([
    listMeetingMatchesForViewer(pool, viewer, { kind: "all" }),
    hasAgenda ? readConnection(pool, user.id) : null,
    loadAiKeyStatus(pool, user.id),
    offersGranola ? hasDismissedGranolaNotice(pool, user.id) : true,
    offersGranola ? loadGranolaImport(pool, user.id) : null,
    cookies(),
  ]);
  const rows = await phoneRowsOf(pool, listed, viewer, now);
  const tour = showsTour ? await Promise.all([hasActiveDevice(pool, user.id), usesElevenLabs(pool, user.id)]) : null;
  return (
    <main className="ph-page" data-el="inicio">
      <PhoneHomeHeader name={user.name} initials={initialsOf(user.name)} avatarUrl={user.avatarUrl} />
      <OfflineLine />
      <HomeCards
        invitesAgenda={hasAgenda && connection === null && cookieJar.get(AGENDA_INVITE_COOKIE)?.value !== "nao"}
        aiKeyFailed={aiKey.showNotice}
        granola={offersGranola && !granolaDismissed ? granolaHomeNotice(granolaImport) : null}
      />
      {connection ? (
        <section aria-label="A seguir">
          <NextHeading />
          <Suspense fallback={<NextMeetingSkeleton />}>
            <NextFromAgenda userId={user.id} now={now} />
          </Suspense>
        </section>
      ) : null}
      <PhoneMeetings
        rows={rows}
        viewer={{ name: user.name, email: user.email }}
        place="home"
        empty={
          <div className="ph-empty" data-el="lista-vazia">
            <i className="ph-glyph" aria-hidden="true" />
            <h2>Nenhuma reunião ainda</h2>
            <p>A primeira que você gravar aparece aqui.</p>
          </div>
        }
      />
      <PhoneRecordButton />
      {tour ? (
        <WelcomeTour
          extensionConnected={tour[0]}
          calendar={!hasAgenda ? "unavailable" : connection ? "connected" : "disconnected"}
          elevenLabsOn={tour[1] !== null}
          isAdmin={isAdmin(user.email)}
          needsAiKey={aiKeyNeedsAttention(aiKey)}
        />
      ) : null}
    </main>
  );
}
