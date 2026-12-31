"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { CAPTURE_LIMITS, type CapturePreferences, type CapturePreferencesPatch, KNOWN_APPS } from "@/lib/capture-preferences";
import { api, errorMessage } from "@/lib/client-api";
import { publishInactivity } from "@/lib/live-capture-preferences";
import type { TranscriberChoice } from "@/lib/preferences";
import { Avatar } from "./Avatar";
import { CopyConsentButton } from "./CopyConsentButton";
import { CheckIcon, ChevronDownIcon, LockIcon, PeopleIcon } from "./icons";
import { LogoutLink } from "./LogoutLink";
import { useOrganization } from "./OrganizationProvider";

function SettingCard({ dataEl, title, hint, children }: { dataEl: string; title?: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <section className="settings-card" data-el={dataEl}>
      {title ? <b className="settings-card-title">{title}</b> : null}
      {hint ? <p className="settings-card-hint">{hint}</p> : null}
      {children}
    </section>
  );
}

function SettingSwitch({ id, checked, disabled, onToggle, title, detail }: { id: string; checked: boolean; disabled: boolean; onToggle: () => void; title: string; detail?: string }) {
  return (
    <div className="settings-switch" data-el={id}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-rotulo`}
        aria-describedby={detail ? `${id}-detalhe` : undefined}
        className="switch"
        disabled={disabled}
        onClick={onToggle}
      >
        <i />
      </button>
      <span>
        <span className="t" id={`${id}-rotulo`}>
          {title}
        </span>
        {detail ? (
          <span className="s" id={`${id}-detalhe`}>
            {detail}
          </span>
        ) : null}
      </span>
    </div>
  );
}

function SaveProblem({ error }: { error: string | null }) {
  return error ? (
    <p className="notice r" role="alert">
      <span>{error}</span>
    </p>
  ) : null;
}

function useCapturePreferences(initial: CapturePreferences) {
  const [capture, setCapture] = useState<CapturePreferences>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(patch: CapturePreferencesPatch): Promise<CapturePreferences | null> {
    const previous = capture;
    setCapture({ ...capture, ...patch });
    setSaving(true);
    setError(null);
    try {
      const result = await api<{ capture: CapturePreferences }>("/api/preferences/capture", { method: "PUT", body: patch });
      setCapture(result.capture);
      publishInactivity({ stopMinutes: result.capture.inactivityStopMinutes, warningSeconds: result.capture.inactivityWarningSeconds });
      return result.capture;
    } catch (caught) {
      setCapture(previous);
      setError(errorMessage(caught));
      return null;
    } finally {
      setSaving(false);
    }
  }

  return { capture, saving, error, save };
}

export function AccountSummary({ name, email, initials, avatarUrl, logoutUrl }: { name: string; email: string; initials: string; avatarUrl: string | null; logoutUrl: string | null }) {
  const organization = useOrganization();
  return (
    <SettingCard dataEl="sua-conta">
      <div className="settings-account-card">
        <Avatar initials={initials} avatarUrl={avatarUrl} className="av g" />
        <span className="settings-account-text">
          <b>{name}</b>
          <span>{email}</span>
        </span>
        {logoutUrl ? (
          <LogoutLink className="btn" href={logoutUrl}>
            Sair
          </LogoutLink>
        ) : null}
      </div>
      <p className="settings-card-hint settings-account-hint">Nome, foto e e-mail vêm da sua conta Google da {organization.name}.</p>
    </SettingCard>
  );
}

const TRANSCRIBERS: {
  value: TranscriberChoice;
  title: string;
  detail: string;
}[] = [
  {
    value: "server",
    title: "Modelo do servidor",
    detail: "O som da aba vira um bloco só, sem separar quem fala.",
  },
  {
    value: "elevenlabs",
    title: "ElevenLabs",
    detail: "As falas voltam separadas por pessoa, e o ZumZum tenta dar nome a cada uma.",
  },
];

export function TranscriberSetting({ initial, elevenLabsAvailable }: { initial: TranscriberChoice; elevenLabsAvailable: boolean }) {
  const router = useRouter();
  const [transcriber, setTranscriber] = useState<TranscriberChoice>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function choose(value: TranscriberChoice) {
    if (value === transcriber) return;
    const previous = transcriber;
    setTranscriber(value);
    setSaving(true);
    setError(null);
    try {
      await api("/api/preferences/recording", {
        method: "PUT",
        body: { transcriber: value },
      });
      router.refresh();
    } catch (caught) {
      setTranscriber(previous);
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingCard dataEl="quem-transcreve" title="Quem transcreve o áudio" hint="Vale para o microfone e o som da aba, no site. A legenda do Meet não passa por aqui.">
      <fieldset className="settings-options" disabled={saving}>
        <legend className="sr-only">Quem transcreve o áudio</legend>
        {TRANSCRIBERS.map((choice) => {
          const unavailable = choice.value === "elevenlabs" && !elevenLabsAvailable;
          const on = transcriber === choice.value;
          return (
            <label key={choice.value} className={unavailable ? "opt off" : on ? "opt on" : "opt"} data-el={`transcritor-${choice.value}`}>
              <input type="radio" className="sr-only" name="transcritor" checked={on} disabled={unavailable} onChange={() => void choose(choice.value)} />
              <span className="radio" aria-hidden="true" />
              <span>
                <span className="t">{choice.title}</span>
                <span className="s">{unavailable ? "Este servidor não tem a chave da ElevenLabs configurada." : choice.detail}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
      <SaveProblem error={error} />
    </SettingCard>
  );
}

const STOP_MINUTES = [0, 5, 10, 15, 20, 30, 45, 60, 90, 120];

function stopLabel(minutes: number): string {
  if (minutes === 0) return "Nunca";
  return minutes === 1 ? "1 minuto sem som" : `${minutes} minutos sem som`;
}

export function StopAfterSilenceSetting({ initial }: { initial: CapturePreferences }) {
  const { capture, saving, error, save } = useCapturePreferences(initial);
  const options = STOP_MINUTES.includes(capture.inactivityStopMinutes) ? STOP_MINUTES : [...STOP_MINUTES, capture.inactivityStopMinutes].sort((a, b) => a - b);
  return (
    <SettingCard
      dataEl="parar-sozinho"
      title="Parar sozinho"
      hint={`Sem som por esse tempo, o ZumZum pergunta se você ainda está aí e para ${CAPTURE_LIMITS.inactivityWarningSeconds} segundos depois.`}
    >
      <label className="settings-line">
        <span>Parar depois de</span>
        <select
          className="btn"
          value={capture.inactivityStopMinutes}
          disabled={saving}
          onChange={(event) => void save({ inactivityStopMinutes: Number(event.target.value) })}
          data-el="minutos-sem-som"
        >
          {options.map((minutes) => (
            <option key={minutes} value={minutes}>
              {stopLabel(minutes)}
            </option>
          ))}
        </select>
      </label>
      <SaveProblem error={error} />
    </SettingCard>
  );
}

export function ConsentSetting({ initial }: { initial: CapturePreferences }) {
  const { capture, saving, error, save } = useCapturePreferences(initial);
  const [draft, setDraft] = useState(initial.consentMessage);
  const changed = draft.trim() !== capture.consentMessage;

  async function saveMessage() {
    const saved = await save({ consentMessage: draft });
    if (saved) setDraft(saved.consentMessage);
  }

  return (
    <>
      <SettingCard dataEl="texto-do-aviso" title={<label htmlFor="aviso-consentimento">Texto do aviso</label>} hint="O que você manda às pessoas da chamada quando começa a gravar.">
        <textarea
          id="aviso-consentimento"
          className="field settings-textarea"
          rows={3}
          maxLength={CAPTURE_LIMITS.consentMessageChars}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          data-el="texto-consentimento"
        />
        <div className="settings-line">
          <button type="button" className="btn primary sm" disabled={saving || !changed} onClick={() => void saveMessage()} data-el="salvar-consentimento">
            Salvar aviso
          </button>
          <CopyConsentButton message={capture.consentMessage} />
          <span className="settings-count" data-el="contador-aviso">
            {draft.length} de {CAPTURE_LIMITS.consentMessageChars}
          </span>
        </div>
      </SettingCard>
      <SettingCard dataEl="colar-no-meet-card">
        <SettingSwitch
          id="colar-no-meet"
          checked={capture.consentAutoPostMeet}
          disabled={saving}
          onToggle={() => void save({ consentAutoPostMeet: !capture.consentAutoPostMeet })}
          title="Colar o aviso no chat do Meet quando a gravação começar"
          detail="Só com a extensão do navegador. Ela escreve o aviso no chat da chamada em seu nome."
        />
      </SettingCard>
      <SaveProblem error={error} />
    </>
  );
}

type Team = { id: string; name: string };

export function DefaultTeamSetting({ teams, initial }: { teams: Team[]; initial: string | null }) {
  const [chosen, setChosen] = useState<string | null>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = teams.find((team) => team.id === chosen) ?? null;

  async function choose(value: string) {
    const next = value === "" ? null : value;
    const previous = chosen;
    setChosen(next);
    setSaving(true);
    setError(null);
    try {
      await api("/api/preferences", {
        method: "PUT",
        body: { defaultFolderId: next },
      });
    } catch (caught) {
      setChosen(previous);
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingCard dataEl="mandar-para" title={<label htmlFor="time-padrao">Ao terminar, mandar para</label>} hint="Vale para o site, a extensão e o app. Dá para trocar durante a gravação.">
      <span className="on-end-field settings-select" data-el="time-padrao">
        <select id="time-padrao" value={chosen ?? ""} disabled={saving} onChange={(event) => void choose(event.target.value)}>
          <option value="">Só você</option>
          {teams.map((team) => (
            <option key={team.id} value={team.id}>
              Time {team.name}
            </option>
          ))}
        </select>
        <span className="btn settings-select-face" aria-hidden="true">
          {current ? <PeopleIcon /> : <LockIcon />}
          {current ? `Time ${current.name}` : "Só você"}
          <ChevronDownIcon />
        </span>
      </span>
      {teams.length === 0 ? <p className="settings-card-hint">Você ainda não está em nenhum time.</p> : null}
      <SaveProblem error={error} />
    </SettingCard>
  );
}

export function RecurringTeamSetting({ initial }: { initial: CapturePreferences }) {
  const { capture, saving, error, save } = useCapturePreferences(initial);
  return (
    <SettingCard dataEl="reuniao-que-se-repete">
      <SettingSwitch
        id="recorrente-mesmo-time"
        checked={capture.recurringSameTeam}
        disabled={saving}
        onToggle={() => void save({ recurringSameTeam: !capture.recurringSameTeam })}
        title="Reunião que se repete vai para o mesmo time da última vez"
        detail="Quando o título é igual ao de uma reunião sua que terminou num time nos últimos 60 dias."
      />
      <SaveProblem error={error} />
    </SettingCard>
  );
}

function BrowserNotificationPermission() {
  const [permission, setPermission] = useState<NotificationPermission | "unsupported" | null>(null);

  useEffect(() => {
    const read = () => setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);

  if (permission === null || permission === "unsupported" || permission === "granted") return null;
  if (permission === "denied") {
    return (
      <p className="settings-card-hint settings-indent" data-el="notificacoes-bloqueadas">
        O navegador bloqueou as notificações deste site. O aviso aparece só com o ZumZum aberto na tela. Para liberar, use o cadeado ao lado do endereço.
      </p>
    );
  }
  return (
    <div className="settings-line settings-indent">
      <button type="button" className="btn sm" data-el="permitir-notificacoes" onClick={() => void Notification.requestPermission().then(setPermission)}>
        Permitir notificações do navegador
      </button>
      <span className="settings-count">Assim o aviso chega com o ZumZum em outra aba.</span>
    </div>
  );
}

export function AgendaReminderSetting({ initial }: { initial: CapturePreferences }) {
  const { capture, saving, error, save } = useCapturePreferences(initial);
  return (
    <SettingCard dataEl="preferencias-agenda" title="Antes da reunião">
      <div className="settings-switches">
        <SettingSwitch
          id="avisar-agenda"
          checked={capture.agendaReminder}
          disabled={saving}
          onToggle={() => void save({ agendaReminder: !capture.agendaReminder })}
          title="Avisar aqui no site quando uma reunião da agenda for começar"
          detail="Um minuto antes, com o botão Gravar."
        />
      </div>
      {capture.agendaReminder ? <BrowserNotificationPermission /> : null}
      <SaveProblem error={error} />
    </SettingCard>
  );
}

export function MeetingDetectionSetting({ initial }: { initial: CapturePreferences }) {
  const { capture, saving, error, save } = useCapturePreferences(initial);
  const knownIds = new Set(KNOWN_APPS.map((app) => app.id));
  const otherMuted = capture.mutedApps.filter((id) => !knownIds.has(id));

  function toggleMuted(appId: string) {
    const muted = capture.mutedApps.includes(appId) ? capture.mutedApps.filter((id) => id !== appId) : [...capture.mutedApps, appId];
    void save({ mutedApps: muted });
  }

  return (
    <SettingCard dataEl="preferencias-deteccao" title="Quando o app detecta uma reunião" hint="O app percebe quando outro programa usa o microfone.">
      <div className="settings-switches">
        <SettingSwitch
          id="avisar-reuniao"
          checked={capture.meetingDetectionNotify}
          disabled={saving}
          onToggle={() =>
            void save({
              meetingDetectionNotify: !capture.meetingDetectionNotify,
            })
          }
          title="Avisar quando uma reunião começar"
        />
        <SettingSwitch
          id="gravar-sozinho"
          checked={capture.autoStart}
          disabled={saving}
          onToggle={() => void save({ autoStart: !capture.autoStart })}
          title="Começar a gravar sozinho"
          detail="O app grava sem perguntar. Avise as pessoas da chamada."
        />
      </div>
      <div className="settings-sub">
        <b>Não avisar nem gravar nestes apps</b>
        <span>Reunião no navegador, como o Google Meet, aparece como o navegador em que ela está aberta.</span>
      </div>
      <div className="chips settings-apps" role="group" aria-label="Apps silenciados" data-el="apps-silenciados">
        {KNOWN_APPS.map((app) => {
          const muted = capture.mutedApps.includes(app.id);
          return (
            <button key={app.id} type="button" className={muted ? "chip w" : "chip"} aria-pressed={muted} disabled={saving} onClick={() => toggleMuted(app.id)} data-el={`app-${app.id}`}>
              {muted ? <CheckIcon /> : null}
              {app.name}
            </button>
          );
        })}
        {otherMuted.map((appId) => (
          <span key={appId} className="chip w" data-el={`app-${appId}`}>
            {appId}
            <button type="button" aria-label={`Voltar a avisar em ${appId}`} onClick={() => toggleMuted(appId)}>
              ×
            </button>
          </span>
        ))}
      </div>
      <SaveProblem error={error} />
    </SettingCard>
  );
}
