"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import type { GranolaPreview } from "@/lib/granola/imports";
import { copyEstimate, fullDate, granolaPlanWarning, granolaRange } from "@/lib/granola/labels";
import { api, ApiError, errorMessage } from "@/lib/client-api";
import { countLabel } from "@/lib/format";
import { FolderIcon, WarningIcon } from "./icons";
import { Modal } from "./Modal";
import { NoteNotice, withoutFinalPeriod } from "./NoteNotice";
import { useOrganization } from "./OrganizationProvider";
import { type SettingsStatus, useReportSettingsStatus } from "./SettingsDialog";

export type GranolaStatus = {
  import: {
    granolaEmail: string;
    connected: boolean;
    state: "previewing" | "copying" | "stopped" | "done";
    total: number;
    copied: number;
    error: string | null;
    finishedAt: string | null;
  } | null;
  counts: { meetings: number; folders: number; templates: number; templatesMissingInstructions: number } | null;
};

const POLL_MILLISECONDS = 2000;
const SETTLE_MILLISECONDS = 3000;
const CONNECT_URL = "/api/granola/connect";

const PROBLEMS: Record<string, { title: string; detail: string }> = {
  "granola-recusado": { title: "O Granola não autorizou o acesso", detail: "Nada foi trazido" },
  "granola-sessao": { title: "O login demorou demais ou foi aberto em outra aba", detail: "Nada foi trazido" },
  "granola-fora": { title: "O Granola não respondeu", detail: "Nada foi trazido. Tente de novo em alguns minutos" },
};

const STOP_REASONS: Record<string, string> = {
  paused: "Você parou a cópia",
  revoked: "O Granola pediu o login de novo",
};

type Phase = "unavailable" | "start" | "preview" | "copying" | "stopped" | "done";

function phaseOf(status: GranolaStatus, available: boolean): Phase {
  const current = status.import;
  if (!available && current?.state !== "done") return "unavailable";
  if (!current) return "start";
  if (current.state === "done") return "done";
  if (current.state === "copying") return "copying";
  if (current.state === "stopped") return "stopped";
  return current.connected ? "preview" : "start";
}

function ErrorNotice({ message, dataEl }: { message: string; dataEl?: string }) {
  return <NoteNotice tone="error" role="alert" dataEl={dataEl} title={withoutFinalPeriod(message)} />;
}

function Start({ problem }: { problem: string | null }) {
  const known = problem ? PROBLEMS[problem] : undefined;
  return (
    <>
      {known ? <NoteNotice tone="error" role="alert" dataEl="granola-erro" title={known.title} detail={known.detail} /> : <p data-el="o-que-vem">Resumo, transcrição, anotações, pastas e modelos. Só você vê.</p>}
      <div className="row wrap">
        <a href={CONNECT_URL} className="btn primary" data-el="entrar-no-granola">
          {known ? "Tentar de novo" : "Entrar no Granola"}
        </a>
        {known ? null : <span className="muted small">Você escolhe o que trazer.</span>}
      </div>
    </>
  );
}

function Progress({ copied, total, stopped }: { copied: number; total: number; stopped: boolean }) {
  const percent = total > 0 ? Math.min(100, Math.round((copied / total) * 100)) : 0;
  return (
    <>
      <div className="row" style={{ alignItems: "baseline" }}>
        <b className="granola-big" data-el="andamento">
          {total > 0 ? `${copied} de ${countLabel(total, "reunião", "reuniões")}` : "Lendo o seu Granola"}
        </b>
        <span className="sp" />
        {!stopped && total > 0 ? <span className="muted small">{copyEstimate(total - copied)}</span> : null}
      </div>
      <div
        className={stopped ? "granola-bar off" : "granola-bar"}
        role="progressbar"
        aria-label="Reuniões trazidas"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={copied}
        data-el="barra"
      >
        <i style={{ width: `${percent}%` }} />
      </div>
    </>
  );
}

function Preview({ onStarted }: { onStarted: () => void }) {
  const organization = useOrganization();
  const [preview, setPreview] = useState<GranolaPreview | null>(null);
  const [failure, setFailure] = useState<{ message: string; reconnect: boolean } | null>(null);
  const [unchecked, setUnchecked] = useState<Set<string>>(() => new Set());
  const [includeUnfiled, setIncludeUnfiled] = useState(true);
  const [includeTemplates, setIncludeTemplates] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const fetchPreview = useCallback(
    () =>
      api<GranolaPreview>("/api/granola/preview").then(setPreview, (problem: unknown) =>
        setFailure({ message: errorMessage(problem), reconnect: problem instanceof ApiError && problem.status === 409 }),
      ),
    [],
  );

  useEffect(() => {
    void fetchPreview();
  }, [fetchPreview]);

  const retry = () => {
    setFailure(null);
    void fetchPreview();
  };

  const chosen = useMemo(() => {
    if (!preview) return 0;
    return preview.meetings.filter(
      (meeting) => !meeting.copied && (meeting.folderIds.length === 0 ? includeUnfiled : meeting.folderIds.some((id) => !unchecked.has(id))),
    ).length;
  }, [preview, unchecked, includeUnfiled]);

  if (failure) {
    return (
      <>
        <ErrorNotice message={failure.message} dataEl="granola-erro" />
        <div className="row">
          {failure.reconnect ? (
            <a href={CONNECT_URL} className="btn primary" data-el="entrar-no-granola">
              Entrar no Granola
            </a>
          ) : (
            <button type="button" className="btn" onClick={retry} data-el="tentar-de-novo">
              Tentar de novo
            </button>
          )}
        </div>
      </>
    );
  }
  if (!preview) return <p className="muted" data-el="lendo-granola">Lendo o seu Granola</p>;

  const toggle = (id: string) =>
    setUnchecked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const alreadyCopied = preview.meetings.filter((meeting) => meeting.copied).length;
  const range = granolaRange(preview.oldest, preview.newest, preview.freePlan);
  const planWarning = granolaPlanWarning(preview.freePlan, preview.transcripts);

  const start = async () => {
    setBusy(true);
    setError("");
    try {
      await api("/api/granola/copy", {
        body: {
          folderIds: preview.folders.filter((folder) => !unchecked.has(folder.id)).map((folder) => folder.id),
          includeUnfiled,
          includeTemplates: includeTemplates && preview.templates > 0,
        },
      });
      onStarted();
    } catch (problem) {
      setError(errorMessage(problem));
      setBusy(false);
    }
  };

  return (
    <>
      <div>
        <p className="granola-big" data-el="resumo-do-granola">
          <b>{countLabel(preview.total, "reunião", "reuniões")}</b>
          {range ? `, ${range}` : ""}
          {alreadyCopied > 0 ? <span className="muted small"> · {countLabel(alreadyCopied, "já veio", "já vieram")}</span> : null}
        </p>
        {planWarning ? (
          <p className="granola-plan-warn" data-el="aviso-plano-granola">
            <WarningIcon />
            {planWarning}
          </p>
        ) : null}
      </div>
      {preview.total > 0 ? (
        <div>
          <p className="small muted">Desmarque o que não é da {organization.name}. Cada pasta vira uma pasta sua.</p>
          <div className="granola-folders" data-el="pastas">
            <div className="granola-folder head" aria-hidden="true">
              <span />
              <span>Pastas</span>
              <span>Reuniões</span>
            </div>
            {preview.folders.map((folder) => {
              const on = !unchecked.has(folder.id);
              return (
                <label key={folder.id} className={on ? "granola-folder" : "granola-folder off"} data-el="pasta-linha">
                  <input type="checkbox" checked={on} onChange={() => toggle(folder.id)} />
                  <span className="name">
                    <FolderIcon size={14} />
                    <span>{folder.title}</span>
                    {folder.subfolders.length > 0 ? <span className="sub">inclui {folder.subfolders.join(", ")}</span> : null}
                  </span>
                  <span className="num">{folder.count}</span>
                </label>
              );
            })}
            {preview.unfiled > 0 ? (
              <label className={includeUnfiled ? "granola-folder" : "granola-folder off"} data-el="sem-pasta">
                <input type="checkbox" checked={includeUnfiled} onChange={(event) => setIncludeUnfiled(event.target.checked)} />
                <span>Sem pasta</span>
                <span className="num">{preview.unfiled}</span>
              </label>
            ) : null}
          </div>
        </div>
      ) : null}
      {preview.templates > 0 ? (
        <label className={includeTemplates ? "granola-folder boxed" : "granola-folder boxed off"} data-el="trazer-modelos">
          <input type="checkbox" checked={includeTemplates} onChange={(event) => setIncludeTemplates(event.target.checked)} />
          <span>
            {countLabel(preview.templates, "modelo que você criou", "modelos que você criou")}{" "}
            <span className="granola-warn">· chegam sem a instrução das seções</span>
          </span>
          <span />
        </label>
      ) : null}
      {error ? <ErrorNotice message={error} /> : null}
      <div className="row wrap" style={{ gap: 12 }}>
        <button
          type="button"
          className="btn primary"
          disabled={busy || (chosen === 0 && !(includeTemplates && preview.templates > 0))}
          onClick={() => void start()}
          data-el="trazer"
        >
          {chosen > 0 ? `Trazer ${countLabel(chosen, "reunião", "reuniões")}` : "Trazer"}
        </button>
        <span className="muted small" data-el="aviso-privado">
          Só você vê. Leva {copyEstimate(chosen)}.
        </span>
      </div>
    </>
  );
}

function Done({ status, onRemoved }: { status: GranolaStatus; onRemoved: () => void }) {
  const counts = status.counts ?? { meetings: 0, folders: 0, templates: 0, templatesMissingInstructions: 0 };
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const remove = async () => {
    setBusy(true);
    setError("");
    try {
      await api("/api/granola/remove", { method: "POST" });
      setConfirming(false);
      onRemoved();
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="granola-nums" data-el="contagem">
        <div>
          <b>{counts.meetings}</b>
          <span>{counts.meetings === 1 ? "reunião" : "reuniões"}</span>
        </div>
        <div data-el="pastas-criadas">
          <b>{counts.folders}</b>
          <span>{counts.folders === 1 ? "pasta" : "pastas"}</span>
        </div>
        <div>
          <b>{counts.templates}</b>
          <span>{counts.templates === 1 ? "modelo" : "modelos"}</span>
        </div>
      </div>
      {counts.templatesMissingInstructions > 0 ? (
        <NoteNotice
          tone="warn"
          dataEl="aviso-modelos"
          title="Os modelos chegaram sem a instrução das seções"
          action={
            <Link href="/modelos" className="btn" data-el="abrir-modelos">
              Completar modelos
            </Link>
          }
        />
      ) : null}
      <NoteNotice tone="ok" dataEl="acesso-apagado" title="Pode cancelar o Granola" detail="Nada daqui some" />
      <div className="row wrap">
        <Link href="/?v=minhas" className="btn primary" data-el="ver-minhas-notas">
          Ver reuniões
        </Link>
        <a href={CONNECT_URL} className="btn" data-el="trazer-de-novo">
          Procurar novas
        </a>
        <span className="sp" />
        <button type="button" className="btn del" onClick={() => setConfirming(true)} data-el="apagar-o-que-veio-do-granola">
          Excluir o que veio
        </button>
      </div>
      {confirming ? (
        <Modal
          title="Excluir o que veio do Granola?"
          description="As reuniões trazidas vão para a lixeira e as pastas que ficarem vazias somem. Os modelos continuam."
          dataEl="dialogo-apagar-granola"
          onClose={() => setConfirming(false)}
          width={440}
        >
          {error ? (
            <div style={{ marginTop: 12 }}>
              <ErrorNotice message={error} />
            </div>
          ) : null}
          <div className="row" style={{ marginTop: 18, justifyContent: "flex-end" }}>
            <button type="button" className="btn ghost" data-el="cancelar" onClick={() => setConfirming(false)}>
              Cancelar
            </button>
            <button type="button" className="btn del" data-el="confirmar-apagar-granola" disabled={busy} onClick={() => void remove()}>
              {busy ? "Excluindo" : "Excluir o que veio"}
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

export function GranolaConnection({ initial, available, problem, unavailableText }: { initial: GranolaStatus; available: boolean; problem: string | null; unavailableText: string }) {
  const router = useRouter();
  const [status, setStatus] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const phase = phaseOf(status, available);
  const current = status.import;

  const refresh = useCallback(async () => {
    try {
      setStatus(await api<GranolaStatus>("/api/granola"));
    } catch {
      return;
    }
  }, []);

  useEffect(() => {
    if (phase !== "copying") return;
    const timer = window.setInterval(() => void refresh(), POLL_MILLISECONDS);
    return () => {
      window.clearInterval(timer);
      router.refresh();
    };
  }, [phase, refresh, router]);

  const act = async (path: string) => {
    setBusy(true);
    setError("");
    try {
      await api(path, { method: "POST" });
      await refresh();
      if (path === "/api/granola/stop") window.setTimeout(() => void refresh(), SETTLE_MILLISECONDS);
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setBusy(false);
    }
  };

  const finishedAt = current?.finishedAt ?? null;
  const granolaEmail = current?.granolaEmail ?? null;
  const description = useMemo<ReactNode>(() => {
    if (phase === "done" && finishedAt) return `Trazido em ${fullDate(finishedAt)}`;
    if (phase === "preview" && granolaEmail)
      return (
        <>
          {granolaEmail} ·{" "}
          <a href={CONNECT_URL} data-el="trocar-conta">
            Trocar de conta
          </a>
        </>
      );
    if ((phase === "copying" || phase === "stopped") && granolaEmail) return granolaEmail;
    return undefined;
  }, [phase, finishedAt, granolaEmail]);
  const chip: Omit<SettingsStatus, "description"> =
    phase === "unavailable"
      ? { label: "Indisponível", on: false }
      : phase === "start"
        ? { label: "Não trazido", on: false }
        : phase === "preview"
          ? { label: "Conectado", on: true }
          : phase === "copying"
            ? { label: "Trazendo", on: false }
            : phase === "stopped"
              ? { label: "Parou", on: false, warn: true }
              : { label: "Trazido", on: true };
  useReportSettingsStatus({ ...chip, description });

  return (
    <section className="settings-card" data-el="granola">
      <div className="granola">
        {phase === "unavailable" ? (
          <p className="muted" data-el="granola-indisponivel">
            {unavailableText}
          </p>
        ) : null}
        {phase === "start" ? <Start problem={problem} /> : null}
        {phase === "preview" ? (
          <Preview
            onStarted={() =>
              setStatus((previous) => ({
                counts: null,
                import: previous.import ? { ...previous.import, state: "copying", total: 0, copied: 0, error: null } : null,
              }))
            }
          />
        ) : null}
        {phase === "copying" && current ? (
          <>
            <Progress copied={current.copied} total={current.total} stopped={false} />
            <div className="row">
              <span className="muted small" data-el="pode-sair">
                Pode fechar esta página.
              </span>
              <span className="sp" />
              <button type="button" className="btn ghost" disabled={busy} onClick={() => void act("/api/granola/stop")} data-el="parar">
                Parar
              </button>
            </div>
          </>
        ) : null}
        {phase === "stopped" && current ? (
          <>
            <Progress copied={current.copied} total={current.total} stopped />
            <NoteNotice tone="warn" dataEl="aviso-parou" title={STOP_REASONS[current.error ?? ""] ?? "O Granola parou de responder"} detail="O que já veio está salvo" />
            <div className="row">
              {current.connected ? (
                <button type="button" className="btn primary" disabled={busy} onClick={() => void act("/api/granola/continue")} data-el="continuar">
                  Continuar
                </button>
              ) : (
                <a href={CONNECT_URL} className="btn primary" data-el="entrar-no-granola">
                  Entrar no Granola
                </a>
              )}
            </div>
          </>
        ) : null}
        {phase === "done" ? (
          <Done
            status={status}
            onRemoved={() => {
              setStatus({ import: null, counts: null });
              router.refresh();
            }}
          />
        ) : null}
        {error ? <ErrorNotice message={error} /> : null}
      </div>
    </section>
  );
}
