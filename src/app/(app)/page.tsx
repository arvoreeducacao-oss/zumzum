import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AGENDA_INVITE_COOKIE } from "@/components/AgendaInvite";
import { AgendaPanel } from "@/components/AgendaPanel";
import { AiKeyNotice } from "@/components/AiKeyNotice";
import { AskBar } from "@/components/AskBar";
import { BrowserGate, LinkedOnly } from "@/components/BrowserGate";
import { EmptyState } from "@/components/EmptyState";
import { GranolaNotice } from "@/components/GranolaNotice";
import { NotesIcon, SearchIcon } from "@/components/icons";
import { MeetingList } from "@/components/MeetingList";
import { PhoneHome } from "@/components/phone/PhoneHome";
import { NewRecordingButton, RecordFab } from "@/components/RecorderProvider";
import { SearchPageField } from "@/components/SearchPageField";
import { SearchResults } from "@/components/SearchResults";
import { WelcomeTour } from "@/components/WelcomeTour";
import { isAdmin } from "@/lib/admin";
import { aiKeyNeedsAttention } from "@/lib/ai-key-labels";
import { loadAiKeyStatus } from "@/lib/ai-keys";
import { agendaDay, agendaDayOffset, loadAgendaForDay } from "@/lib/calendar/agenda";
import { isStillUpcoming } from "@/lib/calendar/agenda-items";
import { calendarSettings } from "@/lib/calendar/settings";
import { getPool } from "@/lib/db";
import { usesElevenLabs } from "@/lib/elevenlabs";
import { countLabel, greeting } from "@/lib/format";
import { granolaSealKey } from "@/lib/granola/auth";
import { loadGranolaImport } from "@/lib/granola/imports";
import { granolaHomeNotice } from "@/lib/granola/labels";
import { firstNameOf } from "@/lib/identity";
import { weekSummary } from "@/lib/meeting-list-view";
import { searchMeetingsForViewer } from "@/lib/meeting-search";
import { listMeetingsForViewer, type MeetingListScope } from "@/lib/meetings";
import { phoneSearchHref } from "@/lib/phone-search";
import { hasDismissedGranolaNotice, hasSeenTour } from "@/lib/preferences";
import { requireCurrentUser, usesPhoneLayout } from "@/lib/session";
import { hasActiveDevice } from "@/lib/users";
import type { TourCalendarState } from "@/lib/tour-steps";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function single(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

export default async function HomePage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireCurrentUser();
  const params = await searchParams;
  const query = single(params.q).trim();
  const view = single(params.v);
  const scope: MeetingListScope = view === "minhas" ? { kind: "mine" } : view === "compartilhadas" ? { kind: "shared" } : { kind: "all" };
  if (await usesPhoneLayout()) {
    if (query || scope.kind !== "all") redirect(phoneSearchHref(query, view));
    return <PhoneHome user={user} showsTour={single(params.tour) === "1"} />;
  }
  const pool = getPool();
  const viewer = { id: user.id, email: user.email };
  const now = new Date();
  const showsAgenda = !query && scope.kind === "all";
  const dayOffset = Math.max(0, agendaDayOffset(single(params.dia)));
  const day = agendaDay(now, dayOffset);
  const offersGranola = showsAgenda && granolaSealKey() !== null;
  const [items, search, extensionConnected, agenda, cookieJar, tourSeen, elevenLabs, granolaDismissed, granolaImport, aiKey] = await Promise.all([
    query ? [] : listMeetingsForViewer(pool, viewer, scope),
    query ? searchMeetingsForViewer(pool, viewer, query) : null,
    hasActiveDevice(pool, user.id),
    showsAgenda ? loadAgendaForDay(pool, user.id, calendarSettings(), day, now) : null,
    cookies(),
    hasSeenTour(pool, user.id),
    usesElevenLabs(pool, user.id),
    offersGranola ? hasDismissedGranolaNotice(pool, user.id) : true,
    offersGranola ? loadGranolaImport(pool, user.id) : null,
    loadAiKeyStatus(pool, user.id),
  ]);
  const tomorrow = agenda?.state === "ready" && dayOffset === 0 && !agenda.items.some((item) => isStillUpcoming(item, now)) ? await loadAgendaForDay(pool, user.id, calendarSettings(), agendaDay(now, 1), now) : null;
  const following = tomorrow?.state === "ready" ? (tomorrow.items[0] ?? null) : null;
  const aiKeyNotice = showsAgenda && aiKey.showNotice ? <AiKeyNotice /> : null;
  const granolaHome = offersGranola && !granolaDismissed ? granolaHomeNotice(granolaImport) : null;
  const granolaNotice = granolaHome ? <GranolaNotice notice={granolaHome} /> : null;
  const showsTour = showsAgenda && (!tourSeen || single(params.tour) === "1");
  const tourCalendar: TourCalendarState = !agenda || agenda.state === "unavailable" ? "unavailable" : agenda.state === "disconnected" ? "disconnected" : "connected";
  const inviteDismissed = cookieJar.get(AGENDA_INVITE_COOKIE)?.value === "nao";
  const agendaBlock = agenda ? (
    <AgendaPanel
      agenda={agenda}
      day={day}
      offset={dayOffset}
      now={now}
      viewer={{ name: user.name, email: user.email, avatarUrl: user.avatarUrl }}
      inviteDismissed={inviteDismissed}
      following={following}
    />
  ) : null;
  const ownsAny = items.some((item) => item.ownerId === user.id);
  const firstAccess = !query && scope.kind === "all" && !ownsAny;
  const pageTitle = query ? "Busca" : view === "minhas" ? "Minhas notas" : view === "compartilhadas" ? "Compartilhadas comigo" : "Início";
  const heading = view === "minhas" ? "Minhas notas" : view === "compartilhadas" ? "Compartilhadas comigo" : `${greeting(now)}, ${firstNameOf(user.name)}`;

  return (
    <main className="main">
      <div className="top home-top">
        <span className="crumb" data-el="caminho">
          <b>{pageTitle}</b>
        </span>
        <span className="sp" />
        {extensionConnected ? null : (
          <Link href="/configuracoes/extensao" className="chip w hide-mobile" data-el="extensao-status">
            Extensão não instalada
          </Link>
        )}
        <NewRecordingButton />
      </div>
      <div className="body">
        <BrowserGate heading={`${greeting(now)}, ${firstNameOf(user.name)}`}>
        {search ? (
          <div className="col">
            <h1 className="sr-only">Busca</h1>
            <SearchPageField query={search.query} />
            {search.total === 0 ? (
              <EmptyState icon={<SearchIcon />} title="Nada encontrado" el="busca-vazia">
                Nenhuma nota ou transcrição que você pode ver tem essas palavras. Tente outras palavras ou um nome de pessoa.
              </EmptyState>
            ) : (
              <>
                <p className="search-count" data-el="resultado-busca">
                  {search.limited ? `Mais de ${search.total} resultados` : countLabel(search.total, "resultado", "resultados")}
                </p>
                <SearchResults search={search} now={now} />
              </>
            )}
          </div>
        ) : firstAccess ? (
          <div className="col">
            <h1>Sua primeira reunião</h1>
            <p className="muted" style={{ marginTop: 6 }}>
              Três passos, uns dois minutos.
            </p>
            <div className="cardx" style={{ marginTop: 18 }} data-el="passos-primeiro-acesso">
              <div className="step done">
                <span className="k">✓</span>
                <div>
                  <b>Entrar com o Google</b>
                  <div className="muted small">{user.email}</div>
                </div>
                <span />
              </div>
              <div className={extensionConnected ? "step done" : "step"} data-el="passo-extensao">
                <span className="k">{extensionConnected ? "✓" : "2"}</span>
                <div>
                  <b>Instalar a extensão do navegador (opcional)</b>
                  <div className="muted small">Com ela, as reuniões do Meet que você grava saem com o nome de quem fala. Chrome e Firefox.</div>
                </div>
                {extensionConnected ? (
                  <span />
                ) : (
                  <Link href="/configuracoes/extensao" className="btn primary" data-el="instalar-extensao">
                    Instalar
                  </Link>
                )}
              </div>
              <div className="step">
                <span className="k">3</span>
                <div>
                  <b>Entrar numa reunião do Meet</b>
                  <div className="muted small">A extensão grava sozinha. Ou grave agora pelo microfone, sem extensão.</div>
                </div>
                <NewRecordingButton label="Gravar agora" dataEl="gravar-agora" primary={false} />
              </div>
            </div>
            <p className="muted small" style={{ marginTop: 12 }} data-el="grava-sozinha">
              Com a extensão instalada, a gravação começa sozinha quando você entra numa reunião do Meet.
            </p>
            {aiKeyNotice}
            {granolaNotice}
            {agendaBlock}
            {items.length > 0 ? (
              <>
                <h2 style={{ marginTop: 28 }}>Compartilhadas com você</h2>
                <MeetingList items={items} viewer={viewer} now={now} />
              </>
            ) : null}
          </div>
        ) : (
          <div className="col">
            <h1>{heading}</h1>
            <p className="muted" style={{ marginTop: 6 }}>
              {view === "compartilhadas" ? "Notas que outras pessoas compartilharam com você." : weekSummary(items, user.id, now)}
            </p>
            {aiKeyNotice}
            {granolaNotice}
            {agendaBlock}
            {items.length === 0 ? (
              <EmptyState icon={<NotesIcon />} title="Nenhuma reunião por aqui" el="lista-vazia">
                As reuniões que você gravar ou que compartilharem com você aparecem aqui.
              </EmptyState>
            ) : (
              <section className="notes-section" aria-label="Notas">
                <div className="section-head">
                  <b>Notas</b>
                </div>
                <MeetingList items={items} viewer={viewer} now={now} />
              </section>
            )}
          </div>
        )}
        </BrowserGate>
      </div>
      <LinkedOnly>
        <AskBar endpoint="/api/ask" placeholder="Pergunte sobre qualquer reunião sua" answerTitle="Pergunta ao ZumZum" after={<RecordFab />} />
        {showsTour ? (
          <WelcomeTour extensionConnected={extensionConnected} calendar={tourCalendar} elevenLabsOn={elevenLabs !== null} isAdmin={isAdmin(user.email)} needsAiKey={aiKeyNeedsAttention(aiKey)} />
        ) : null}
      </LinkedOnly>
    </main>
  );
}
