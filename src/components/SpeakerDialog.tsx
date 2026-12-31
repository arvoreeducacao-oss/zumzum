"use client";

import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { clockTime, countLabel } from "@/lib/format";
import { Avatar } from "./Avatar";
import { CameraIcon, MicIcon } from "./icons";
import type { ClientPerson, ClientSpeaker, ClientVoiceDetails } from "./meeting-types";
import { Modal } from "./Modal";
import { NoteNotice } from "./NoteNotice";
import { useOrganization } from "./OrganizationProvider";
import { useOnPhoneScreen } from "./phone-screen";

export type SpeakerChange = { speakers: ClientSpeaker[]; notesChanged: boolean };

type Props = {
  meetingId: string;
  speaker: string;
  voices: ClientSpeaker[];
  onClose: () => void;
  onSaved: (change: SpeakerChange) => void;
  onShowLine: (key: string) => void;
};

const SEARCH_DELAY_MS = 250;
const SEARCH_MIN_CHARS = 2;
const WIDE_DIALOG_PX = 800;
const NARROW_DIALOG_PX = 480;

function mergedNames(current: ClientSpeaker | undefined, target: ClientSpeaker, speaker: string): { removed: string; kept: string } {
  const currentKnown = current ? !current.anonymous : true;
  if (target.anonymous && currentKnown) return { removed: target.speaker, kept: speaker };
  return { removed: speaker, kept: target.speaker };
}

function voiceWindow(details: ClientVoiceDetails): string {
  const lines = countLabel(details.lineCount, "fala", "falas");
  if (!details.firstAt || !details.lastAt) return lines;
  const first = clockTime(details.firstAt);
  const last = clockTime(details.lastAt);
  return first === last ? `${lines}, às ${first}` : `${lines}, das ${first} às ${last}`;
}

function dropSummary(count: number, kept: number, speaker: string): string {
  const leaving = count === 1 ? "Ela sai da transcrição desta reunião" : "Elas saem da transcrição desta reunião";
  if (kept <= 0) return `${leaving}, e ${speaker} sai da lista de quem falou.`;
  return kept === 1 ? `${leaving}. A outra fala de ${speaker} fica.` : `${leaving}. As outras ${kept} falas de ${speaker} ficam.`;
}

function orderedVoices(voices: ClientSpeaker[], source: ClientVoiceDetails["source"]): ClientSpeaker[] {
  if (!source) return voices;
  const recorder = voices.filter((voice) => voice.origin === "recorder");
  const others = voices.filter((voice) => voice.origin !== "recorder");
  return source === "mic" ? [...recorder, ...others] : [...others, ...recorder];
}

function VoiceEvidence({ details, failed, speaker, busy, onDrop, onShowLine }: { details: ClientVoiceDetails | null; failed: boolean; speaker: string; busy: boolean; onDrop: () => void; onShowLine: (key: string) => void }) {
  if (failed) return <p className="muted small">Não consegui trazer as falas desta voz.</p>;
  if (!details) return <p className="muted small">Buscando as falas desta voz</p>;
  const repeats = details.repeats;
  return (
    <>
      <p className="voice-origin" data-el="origem">
        {details.source === "call" ? <CameraIcon /> : <MicIcon size={14} />}
        <span>
          {details.source === "call" ? "Da chamada" : "Do seu microfone"} · {voiceWindow(details)}
        </span>
      </p>
      {repeats ? (
        <NoteNotice tone="warn" dataEl="aviso-eco" title="Parece o som da chamada" detail={`${countLabel(repeats.count, "fala repete", "falas repetem")} o que ${repeats.speaker} disse logo antes.`}>
          <span className="voice-echo-action">
            <button type="button" className="btn sm" data-el="tirar-falas-repetidas" disabled={busy} onClick={onDrop}>
              {repeats.count === 1 ? "Tirar a fala" : `Tirar as ${repeats.count} falas`}
            </button>
          </span>
        </NoteNotice>
      ) : null}
      {details.excerpts.length > 0 ? (
        <div className="voice-excerpts" data-el="trechos" role="list" aria-label={`O que ${speaker} disse`}>
          {details.excerpts.map((excerpt) => (
            <div key={excerpt.key} className="voice-excerpt" role="listitem" data-el="trecho">
              <span className="voice-time">{clockTime(excerpt.at)}</span>
              {excerpt.before ? (
                <p className="before">
                  <b>{excerpt.before.speaker}</b> {excerpt.before.text}
                </p>
              ) : null}
              <p className="said-by-voice">
                <b>{speaker}</b> {excerpt.text}
              </p>
            </div>
          ))}
        </div>
      ) : null}
      {details.firstKey ? (
        <button type="button" className="link-btn voice-show-line" data-el="ver-na-transcricao" onClick={() => onShowLine(details.firstKey!)}>
          Ver na transcrição
        </button>
      ) : null}
    </>
  );
}

export function SpeakerDialog({ meetingId, speaker, voices, onClose, onSaved, onShowLine }: Props) {
  const onPhone = useOnPhoneScreen();
  const organization = useOrganization();
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<ClientPerson[]>([]);
  const [outside, setOutside] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [merging, setMerging] = useState<ClientSpeaker | null>(null);
  const [dropping, setDropping] = useState(false);
  const [details, setDetails] = useState<ClientVoiceDetails | null>(null);
  const [detailsFailed, setDetailsFailed] = useState(false);
  const current = voices.find((voice) => voice.speaker === speaker);
  const otherVoices = orderedVoices(
    voices.filter((voice) => voice.speaker !== speaker),
    details?.source ?? null,
  );
  const merge = merging ? mergedNames(current, merging, speaker) : null;
  const searching = query.trim().length >= SEARCH_MIN_CHARS;
  const shownPeople = searching ? people : [];
  const invitees = !searching && details ? details.invitees : [];
  const repeats = details?.repeats ?? null;

  useEffect(() => {
    let cancelled = false;
    api<{ voice: ClientVoiceDetails }>(`/api/meetings/${meetingId}/speakers/voice?speaker=${encodeURIComponent(speaker)}`)
      .then((result) => {
        if (!cancelled) setDetails(result.voice);
      })
      .catch(() => {
        if (!cancelled) setDetailsFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [meetingId, speaker]);

  useEffect(() => {
    const term = query.trim();
    if (term.length < SEARCH_MIN_CHARS) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api<{ people: ClientPerson[] }>(`/api/people?q=${encodeURIComponent(term)}`)
        .then((result) => {
          if (!cancelled) setPeople(result.people);
        })
        .catch(() => {
          if (!cancelled) setPeople([]);
        });
    }, SEARCH_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  async function save(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const result = await api<SpeakerChange>(`/api/meetings/${meetingId}/speakers`, { method: "PUT", body: { from: speaker, ...body } });
      onSaved(result);
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  }

  async function dropRepeats() {
    setBusy(true);
    setError(null);
    try {
      const result = await api<SpeakerChange>(`/api/meetings/${meetingId}/speakers/voice?speaker=${encodeURIComponent(speaker)}`, { method: "DELETE" });
      onSaved(result);
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  }

  const title = merging ? `Juntar ${speaker} e ${merging.speaker}?` : dropping && repeats ? `Tirar ${countLabel(repeats.count, "fala repetida", "falas repetidas")}?` : `Quem é ${speaker}?`;
  const keptLines = details && repeats ? details.lineCount - repeats.count : 0;

  return (
    <Modal
      title={title}
      description={merging || dropping ? undefined : "A troca vale para a transcrição e para as notas."}
      dataEl={dropping ? "confirmar-tirar-eco" : "dialogo-quem-fala"}
      onClose={onClose}
      width={merging || dropping ? NARROW_DIALOG_PX : WIDE_DIALOG_PX}
    >
      {merging && merge ? (
        <div style={{ marginTop: 16 }} data-el="confirmar-juntar">
          <p style={{ margin: 0 }}>
            As falas de <b>{merge.removed}</b> passam a ser de <b>{merge.kept}</b>, na transcrição e na nota. Depois não dá para separar de novo.
          </p>
          <div className="row" style={{ justifyContent: "space-between", marginTop: 16 }}>
            <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setMerging(null)}>
              Voltar
            </button>
            <button type="button" className="btn primary" data-el="juntar-vozes" disabled={busy} onClick={() => void save({ into: merging.speaker })}>
              {busy ? "Juntando" : "Juntar as vozes"}
            </button>
          </div>
        </div>
      ) : dropping && repeats ? (
        <div style={{ marginTop: 8 }}>
          <p className="muted" style={{ margin: 0 }} data-el="o-que-acontece">
            {dropSummary(repeats.count, keptLines, speaker)}
          </p>
          <div className="row" style={{ justifyContent: "space-between", marginTop: 16 }}>
            <button type="button" className="btn ghost sm" data-el="voltar" disabled={busy} onClick={() => setDropping(false)}>
              Voltar
            </button>
            <button type="button" className="btn del" data-el="tirar-as-falas" disabled={busy} onClick={() => void dropRepeats()}>
              {busy ? "Tirando" : "Tirar as falas"}
            </button>
          </div>
        </div>
      ) : outside ? (
        <form
          className="stack"
          style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}
          onSubmit={(event) => {
            event.preventDefault();
            void save({ name: name.trim(), email: email.trim() || null });
          }}
        >
          <input className="field" autoFocus maxLength={60} placeholder="Nome" aria-label="Nome de quem fala" value={name} onChange={(event) => setName(event.target.value)} />
          <input className="field" type="email" maxLength={254} placeholder="E-mail, se souber" aria-label="E-mail de quem fala" value={email} onChange={(event) => setEmail(event.target.value)} />
          <div className="row" style={{ justifyContent: "space-between" }}>
            <button type="button" className="btn ghost sm" onClick={() => setOutside(false)}>
              Buscar na {organization.name}
            </button>
            <button type="submit" className="btn primary" data-el="salvar-pessoa-de-fora" disabled={busy || !name.trim()}>
              {busy ? "Salvando" : "Salvar"}
            </button>
          </div>
        </form>
      ) : (
        <div className="voice-cols">
          <section data-el="o-que-a-voz-disse">
            <VoiceEvidence details={details} failed={detailsFailed} speaker={speaker} busy={busy} onDrop={() => setDropping(true)} onShowLine={onShowLine} />
          </section>
          <section data-el="quem-e">
            <input
              className="field"
              style={{ width: "100%" }}
              autoFocus={!onPhone}
              maxLength={80}
              placeholder="Busque pelo nome ou e-mail"
              aria-label={`Buscar pessoa da ${organization.name}`}
              data-el="buscar-pessoa"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div style={{ marginTop: 8 }} role="list" aria-label={`Pessoas da ${organization.name}`}>
              {shownPeople.map((person) => (
                <div key={person.userId} className="step" role="listitem">
                  <Avatar initials={person.name.charAt(0).toUpperCase()} avatarUrl={person.avatarUrl} className="k" />
                  <div style={{ minWidth: 0 }}>
                    <b>{person.name}</b>
                    <div className="muted small" style={{ overflowWrap: "anywhere" }}>
                      {person.email}
                    </div>
                  </div>
                  <button type="button" className="btn sm" data-el="escolher-pessoa" disabled={busy} onClick={() => void save({ userId: person.userId })}>
                    É esta
                  </button>
                </div>
              ))}
              {searching && shownPeople.length === 0 ? <p className="muted small">Ninguém da {organization.name} com esse nome no ZumZum.</p> : null}
            </div>
            {invitees.length > 0 ? (
              <div className="voice-invitees" data-el="convidados-sem-voz" role="list" aria-label="Convidados sem voz nesta reunião">
                <div className="muted small">Convidados sem voz nesta reunião</div>
                {invitees.map((invitee) => (
                  <div key={invitee.email} className="step" role="listitem">
                    <Avatar initials={invitee.name.charAt(0).toUpperCase()} avatarUrl={invitee.avatarUrl} className="k" />
                    <div style={{ minWidth: 0 }}>
                      <b>{invitee.name}</b>
                      <div className="muted small" style={{ overflowWrap: "anywhere" }}>
                        {invitee.email}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn sm"
                      data-el="escolher-convidado"
                      disabled={busy}
                      onClick={() => void save(invitee.userId ? { userId: invitee.userId } : { name: invitee.name, email: invitee.email })}
                    >
                      É esta
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
            <button
              type="button"
              className="btn ghost sm"
              style={{ marginTop: 10 }}
              data-el="pessoa-de-fora"
              onClick={() => {
                setName(query.includes("@") ? "" : query.trim());
                setEmail(query.includes("@") ? query.trim() : "");
                setOutside(true);
              }}
            >
              É alguém de fora da {organization.name}
            </button>
            {otherVoices.length > 0 ? (
              <div style={{ marginTop: 16, paddingTop: 12, borderTop: "1px solid var(--oat)" }} data-el="mesma-voz">
                <div className="muted small">É a mesma pessoa de outra voz?</div>
                <div role="list" aria-label="Outras vozes desta reunião">
                  {otherVoices.map((voice) => (
                    <div key={voice.speaker} className="step" role="listitem">
                      <Avatar initials={voice.anonymous ? "?" : voice.speaker.charAt(0).toUpperCase()} avatarUrl={voice.avatarUrl} className="k" />
                      <span className="row" style={{ gap: 6, minWidth: 0 }}>
                        <b style={{ minWidth: 0, overflowWrap: "anywhere" }}>{voice.speaker}</b>
                        {voice.origin === "recorder" ? <span className="chip">gravou</span> : null}
                      </span>
                      <button type="button" className="btn sm" data-el="escolher-voz" disabled={busy} onClick={() => setMerging(voice)}>
                        Juntar
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </section>
        </div>
      )}
      {error ? (
        <div className="notice r" role="alert" style={{ marginTop: 12 }}>
          <span>{error}</span>
        </div>
      ) : null}
    </Modal>
  );
}
