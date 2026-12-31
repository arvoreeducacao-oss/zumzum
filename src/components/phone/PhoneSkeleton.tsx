import { PHONE_SEARCH_PATH } from "@/lib/phone-search";
import { PhoneBack, WaitingTopBar } from "./note/NoteTopBar";
import type { OpeningNote } from "./opening";
import { PhoneIcon } from "./PhoneIcon";
import { PhoneRecordButton } from "./PhoneRecord";

const ROWS = [
  [190, 130, 170],
  [176, 180, 220],
  [196, 170, 250],
  [160, 110, 180],
] as const;

export function NextMeetingSkeleton() {
  return (
    <div className="ph-next" aria-hidden="true">
      <span className="ph-sk" style={{ width: 250, height: 20, marginTop: 3 }} />
      <span className="ph-sk" style={{ width: 170, height: 14, marginTop: 12 }} />
      <span className="ph-sk" style={{ width: 90, height: 32, borderRadius: 16, margin: "18px 0 6px" }} />
    </div>
  );
}

export function RowsSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="ph-sec">
        <span className="ph-sk" style={{ width: 56, height: 14 }} />
      </div>
      {ROWS.map((widths, index) => (
        <div key={index} className="ph-li">
          <div className="ph-row">
            <span className="ph-sk" style={{ width: 48, height: 48, borderRadius: 24, marginTop: 3 }} />
            <span className="ph-grow">
              <span className="ph-sk" style={{ width: widths[0], height: 15, marginTop: 4 }} />
              <span className="ph-sk" style={{ width: widths[1], height: 11, marginTop: 9 }} />
              <span className="ph-sk" style={{ width: widths[2], height: 13, marginTop: 10 }} />
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

export function PhoneHomeSkeleton() {
  return (
    <main className="ph-page" aria-busy="true" data-el="inicio-carregando">
      <header className="ph-top">
        <h1>Reuniões</h1>
      </header>
      <NextMeetingSkeleton />
      <RowsSkeleton />
      <PhoneRecordButton />
    </main>
  );
}

function BoxSkeleton({ widths }: { widths: number[] }) {
  return (
    <div aria-hidden="true">
      <div className="ph-sec">
        <span className="ph-sk" style={{ width: 56, height: 14 }} />
      </div>
      <div className="ph-group-box">
        {widths.map((width, index) => (
          <div key={index} className="ph-op">
            <span className="ph-sk" style={{ width: 24, height: 24 }} />
            <span className="ph-sk" style={{ width, height: 14 }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function PhoneAccountSkeleton() {
  return (
    <main className="ph-page ph-push ph-account" aria-busy="true" data-el="conta-carregando">
      <header className="ph-nav">
        <PhoneBack href="/" label="Voltar" />
      </header>
      <div className="ph-owner" aria-hidden="true">
        <span className="ph-sk" style={{ width: 64, height: 64, borderRadius: 32 }} />
        <span className="ph-grow">
          <span className="ph-sk" style={{ width: 150, height: 20 }} />
          <span className="ph-sk" style={{ width: 190, height: 13, marginTop: 9 }} />
        </span>
      </div>
      <BoxSkeleton widths={[110, 70]} />
      <BoxSkeleton widths={[150, 100, 160, 170]} />
    </main>
  );
}

export function PhonePaneSkeleton() {
  return (
    <div className="ph-pane-wait" aria-hidden="true">
      <span className="ph-sk" style={{ height: 132, borderRadius: 24 }} />
      <span className="ph-sk" style={{ height: 96, borderRadius: 24 }} />
    </div>
  );
}

export function PhonePanePageSkeleton({ title }: { title: string }) {
  return (
    <main className="ph-page reading ph-push ph-pane" aria-busy="true" data-el="painel-carregando">
      <header className="ph-nav">
        <PhoneBack href="/configuracoes" label="Voltar" />
      </header>
      <div className="ph-head">
        <h1>{title}</h1>
      </div>
      <PhonePaneSkeleton />
    </main>
  );
}

export function PhoneSearchSkeleton() {
  return (
    <main className="ph-page ph-push finding" aria-busy="true" data-el="busca-carregando">
      <header className="ph-top finding" aria-hidden="true">
        <div className="ph-find ph-glass">
          <PhoneIcon name="magnifying-glass" size={22} />
        </div>
        <span className="ph-shut">
          <PhoneIcon name="x" size={20} />
        </span>
      </header>
      <div className="ph-chips scopes" aria-hidden="true" style={{ height: 44 }} />
      <BoxSkeleton widths={[80, 130]} />
      <BoxSkeleton widths={[110, 90]} />
    </main>
  );
}

export function PhonePlaceSkeleton({ back = PHONE_SEARCH_PATH }: { back?: string }) {
  return (
    <main className="ph-page ph-push place" aria-busy="true" data-el="lista-carregando">
      <header className="ph-nav">
        <PhoneBack href={back} label="Voltar" />
      </header>
      <div className="ph-head" aria-hidden="true">
        <span className="ph-sk" style={{ width: 170, height: 28, margin: "9px 0 14px" }} />
        <span className="ph-sk" style={{ width: 120, height: 14 }} />
      </div>
      <RowsSkeleton />
    </main>
  );
}

export function PhoneAgendaSkeleton() {
  return (
    <main className="ph-page ph-push" aria-busy="true" data-el="agenda-carregando">
      <header className="ph-nav">
        <PhoneBack href="/" label="Voltar" />
        <h1>Agenda</h1>
      </header>
      <div className="ph-weeks" data-placed="" aria-hidden="true" />
      <NextMeetingSkeleton />
    </main>
  );
}

export function PhoneNoteSkeleton({ note }: { note: OpeningNote | null }) {
  return (
    <main className="ph-page reading ph-push" aria-busy="true" data-el="reuniao-carregando">
      <WaitingTopBar shares={note?.canShare} />
      <div className="ph-head">
        <span className="ph-sk" aria-hidden="true" style={{ width: 110, height: 14, margin: "3px 0" }} />
        {note?.title ? <h1>{note.title}</h1> : <span className="ph-sk" aria-hidden="true" style={{ width: 270, height: 28, margin: "9px 0 5px" }} />}
        <span className="ph-sk" aria-hidden="true" style={{ width: 190, height: 36, borderRadius: 18, marginTop: 18 }} />
      </div>
    </main>
  );
}

export function PhoneTasksSkeleton() {
  return (
    <main className="ph-page reading ph-push" aria-busy="true" data-el="tarefas-carregando">
      <header className="ph-nav">
        <PhoneBack href="/configuracoes" label="Voltar" />
      </header>
      <div className="ph-head">
        <h1>Suas tarefas</h1>
      </div>
      <div aria-hidden="true">
        {ROWS.map((widths, index) => (
          <div key={index} className="ph-task">
            <span className="ph-sk" style={{ width: 24, height: 24, marginTop: index === 0 ? 74 : 0 }} />
            <span className="ph-sk" style={{ width: widths[2], height: 14, marginTop: index === 0 ? 78 : 4 }} />
          </div>
        ))}
      </div>
    </main>
  );
}
