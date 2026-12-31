"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { AiKeyStatus } from "@/lib/ai-keys";
import { aiKeyDetail, aiKeyFailedText, aiKeyFailedTitle, aiKeyFixHint, aiKeySettingsStatus } from "@/lib/ai-key-labels";
import { api, errorMessage } from "@/lib/client-api";
import { CheckIcon, ExternalIcon, KeyIcon, LockIcon, SparkIcon } from "./icons";
import { useReportSettingsStatus } from "./SettingsDialog";

function KeyForm({ status, onSaved, cta }: { status: AiKeyStatus; onSaved: (next: AiKeyStatus) => void; cta: string }) {
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving || !key.trim()) return;
    setSaving(true);
    setError(null);
    try {
      onSaved(await api<AiKeyStatus>("/api/ai-key", { method: "PUT", body: { key } }));
      setKey("");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="ai-key-form" onSubmit={(event) => void save(event)} data-el="form-chave">
      <div className="ai-key-row">
        <input
          className="field ai-key-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="sk-ant-…"
          aria-label="Chave da Anthropic"
          aria-invalid={error ? true : undefined}
          value={key}
          onChange={(event) => setKey(event.target.value)}
          disabled={!status.available}
          data-el="campo-chave"
        />
        <button type="submit" className="btn primary" disabled={saving || !key.trim() || !status.available} data-el="salvar-chave">
          {saving ? "Testando a chave…" : cta}
        </button>
      </div>
      {error ? (
        <p className="field-error" role="alert" data-el="erro-chave">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function SafetyNotes() {
  return (
    <ul className="ai-key-notes" data-el="notas-da-chave">
      <li>
        <LockIcon size={14} />
        <span>O ZumZum guarda a chave com criptografia e só usa nas suas notas. Ninguém vê a chave depois de salva.</span>
      </li>
      <li>
        <CheckIcon color="currentColor" />
        <span>Se a sua chave falhar, a nota sai mesmo assim, e o ZumZum te avisa aqui e no Início.</span>
      </li>
    </ul>
  );
}

function ConsoleLink({ href, className = "btn sm" }: { href: string; className?: string }) {
  return (
    <a className={className} href={href} target="_blank" rel="noreferrer" data-el="abrir-console">
      Abrir o console
      <ExternalIcon size={14} />
    </a>
  );
}

export function AiKeySettings({ initial }: { initial: AiKeyStatus }) {
  const router = useRouter();
  const [status, setStatus] = useState<AiKeyStatus>(initial);
  const [replacing, setReplacing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useReportSettingsStatus(aiKeySettingsStatus(status));

  function applied(next: AiKeyStatus) {
    setStatus(next);
    setReplacing(false);
    setError(null);
    router.refresh();
  }

  async function remove() {
    if (removing) return;
    setRemoving(true);
    setError(null);
    try {
      applied(await api<AiKeyStatus>("/api/ai-key", { method: "DELETE" }));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRemoving(false);
    }
  }

  const removeError = error ? (
    <p className="notice r" role="alert">
      <span>{error}</span>
    </p>
  ) : null;

  if (!status.available) {
    return (
      <p className="notice i" data-el="chave-indisponivel">
        <span>Guardar chave de IA ainda não está ligado neste servidor. Fale com o time de tecnologia.</span>
      </p>
    );
  }

  if (status.state === "ok" && !replacing) {
    return (
      <>
        <section className="settings-card ai-key-status" data-el="chave-em-uso">
          <span className="ai-key-icon on">
            <KeyIcon />
          </span>
          <div className="ai-key-text">
            <b data-el="modelo-nome">Claude Sonnet, pela sua chave</b>
            <span className="muted small" data-el="chave-detalhe">
              {aiKeyDetail(status)}
            </span>
          </div>
          <span className="row">
            <button type="button" className="btn sm" onClick={() => setReplacing(true)} data-el="trocar-chave">
              Trocar
            </button>
            <button type="button" className="btn ghost sm" disabled={removing} onClick={() => void remove()} data-el="tirar-chave">
              Tirar
            </button>
          </span>
        </section>
        {removeError}
        <section className="settings-card">
          <SafetyNotes />
        </section>
      </>
    );
  }

  if (status.state === "failed" && !replacing) {
    return (
      <>
        <div className="notice stack" role="status" data-el="chave-falhou">
          <span className="notice-text">
            <b>{aiKeyFailedTitle(status)}</b>
            <span>{aiKeyFailedText(status)}</span>
          </span>
        </div>
        <section className="settings-card" data-el="arrumar-chave">
          <b className="settings-card-title">Ponha créditos ou cole uma chave nova</b>
          <p className="settings-card-hint">{aiKeyFixHint(status)}</p>
          <KeyForm status={status} onSaved={applied} cta="Salvar" />
          <div className="ai-key-actions">
            <ConsoleLink href={status.consoleUrl} />
            <span className="sp" />
            <button type="button" className="btn ghost sm" disabled={removing} onClick={() => void remove()} data-el="tirar-chave">
              Tirar a chave
            </button>
          </div>
        </section>
        {removeError}
      </>
    );
  }

  return (
    <>
      <section className="settings-card ai-key-status" data-el="modelo">
        <span className="ai-key-icon">
          <SparkIcon />
        </span>
        <div className="ai-key-text">
          <b data-el="modelo-nome">{replacing ? "Trocar a sua chave" : "Falta a sua chave"}</b>
          <span className="muted small" data-el="modelo-explica">
            Suas notas e respostas usam o Claude Sonnet. Com a sua chave, elas passam a sair pela sua conta da Anthropic.
          </span>
        </div>
      </section>
      <section className="settings-card" data-el="passos-chave">
        <b className="settings-card-title">Configure em 3 passos</b>
        <div className="settings-steps">
          <div className="step" data-el="passo-console">
            <span className="k">1</span>
            <div>
              <b>Entre no console da Anthropic</b>
              <div className="muted small">Use o seu e-mail. Se for a primeira vez, a Anthropic pede um cartão para os créditos.</div>
            </div>
            <ConsoleLink href={status.consoleUrl} />
          </div>
          <div className="step" data-el="passo-criar">
            <span className="k">2</span>
            <div>
              <b>Crie uma chave</b>
              <div className="muted small">Em Settings, abra API Keys e clique em Create Key. Escolha um workspace e dê o nome ZumZum.</div>
            </div>
            <span />
          </div>
          <div className="step" data-el="passo-colar">
            <span className="k">3</span>
            <div>
              <b>Copie e cole aqui</b>
              <div className="muted small">A chave começa com sk-ant- e só aparece uma vez.</div>
            </div>
            <span />
          </div>
        </div>
        <KeyForm status={status} onSaved={applied} cta="Salvar" />
        {replacing ? (
          <button type="button" className="btn ghost sm" onClick={() => setReplacing(false)} data-el="cancelar-troca">
            Manter a chave atual
          </button>
        ) : null}
        <SafetyNotes />
      </section>
    </>
  );
}
