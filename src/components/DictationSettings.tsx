"use client";

import Link from "next/link";
import { useState } from "react";
import type { KeyboardPhone } from "@/lib/app-dictation";
import { api, errorMessage } from "@/lib/client-api";
import type { DictationRecord, DictationStats } from "@/lib/dictation/history";
import { DICTATION_LIMITS, type AppCategory, type CleanupLevel, type DictationPreferences, type DictationStyle, type Snippet } from "@/lib/dictation/preferences";
import { clockTime, dayLabel } from "@/lib/format";
import { EmptyState } from "./EmptyState";
import { CopyIcon, MicIcon } from "./icons";
import { Modal } from "./Modal";
import { WithoutAppKeyboard } from "./phone/account/PhoneKeyboard";

type Props = { initialPreferences: DictationPreferences; initialHistory: DictationRecord[]; stats: DictationStats; phone?: KeyboardPhone | null };

const CLEANUP_OPTIONS: { value: CleanupLevel; title: string; hint: string }[] = [
  { value: "none", title: "Nada", hint: "Cola do jeito que você falou." },
  { value: "light", title: "Pouco", hint: "Tira os vícios de fala e põe pontuação." },
  { value: "medium", title: "Mais", hint: "Organiza em frases, parágrafos e listas." },
];

const CATEGORY_ROWS: { category: AppCategory; title: string; examples: string }[] = [
  { category: "messages", title: "Mensagens", examples: "Slack, WhatsApp, Teams" },
  { category: "email", title: "E-mail", examples: "Mail, Outlook" },
  { category: "documents", title: "Documentos", examples: "Notion, Docs, Linear" },
  { category: "code", title: "Código", examples: "Cursor, Terminal, Claude" },
  { category: "other", title: "Outros apps", examples: "Navegador e o resto" },
];

const STYLE_LABELS: Record<DictationStyle, string> = { formal: "Formal", casual: "Casual", "very-casual": "Bem casual" };

export function DictationSettings({ initialPreferences, initialHistory, stats, phone = null }: Props) {
  const [preferences, setPreferences] = useState(initialPreferences);
  const [history, setHistory] = useState(initialHistory);
  const [word, setWord] = useState("");
  const [snippet, setSnippet] = useState<Snippet>({ trigger: "", text: "" });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [forgetting, setForgetting] = useState<DictationRecord | null>(null);
  const [forgetBusy, setForgetBusy] = useState(false);

  async function save(patch: Partial<DictationPreferences>) {
    const previous = preferences;
    setPreferences({ ...preferences, ...patch });
    setError(null);
    setSaved(false);
    try {
      const { dictation } = await api<{ dictation: DictationPreferences }>("/api/dictation/preferences", { method: "PUT", body: patch });
      setPreferences(dictation);
      setSaved(true);
    } catch (caught) {
      setPreferences(previous);
      setError(errorMessage(caught));
    }
  }

  function addWord(event: React.FormEvent) {
    event.preventDefault();
    const clean = word.trim();
    if (!clean) return;
    setWord("");
    void save({ dictionary: [...preferences.dictionary.filter((existing) => existing.toLowerCase() !== clean.toLowerCase()), clean] });
  }

  function addSnippet(event: React.FormEvent) {
    event.preventDefault();
    if (!snippet.trigger.trim() || !snippet.text.trim()) return;
    const next = [...preferences.snippets.filter((existing) => existing.trigger.toLowerCase() !== snippet.trigger.trim().toLowerCase()), { trigger: snippet.trigger.trim(), text: snippet.text.trim() }];
    setSnippet({ trigger: "", text: "" });
    void save({ snippets: next });
  }

  async function copy(entry: DictationRecord) {
    try {
      await navigator.clipboard.writeText(entry.text);
      setCopiedId(entry.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setError("Não consegui copiar. Selecione o texto e copie à mão.");
    }
  }

  async function forget(entry: DictationRecord) {
    setForgetBusy(true);
    try {
      await api(`/api/dictation/${entry.id}`, { method: "DELETE" });
      setHistory((current) => current.filter((item) => item.id !== entry.id));
      setForgetting(null);
    } catch (caught) {
      setError(errorMessage(caught));
      setForgetting(null);
    } finally {
      setForgetBusy(false);
    }
  }

  return (
    <>
      <div className="chips" style={{ marginTop: 14 }} data-el="ditado-semana">
        <span className="chip g">{stats.words === 1 ? "1 palavra" : `${stats.words} palavras`} nos últimos 7 dias</span>
        <span className="chip">{stats.dictations === 1 ? "1 ditado" : `${stats.dictations} ditados`}</span>
        {stats.minutes > 0 ? <span className="chip">{stats.minutes} min falando</span> : null}
      </div>
      <WithoutAppKeyboard expected={phone}>
        <div className="notice g stack" style={{ marginTop: 14 }} data-el="ditado-app">
          <b>O ditado mora no app de computador.</b>
          <span>
            Baixe em <Link href="/configuracoes/app">Configurações, App no computador</Link>. No Mac, ele pede a permissão de Acessibilidade para colar o texto no app em que você está. Segure <kbd>fn</kbd> e <kbd>ctrl</kbd> com um texto selecionado para pedir uma mudança nele, como &quot;deixa mais curto&quot;.
          </span>
        </div>
      </WithoutAppKeyboard>

      {error ? (
        <div className="notice r" role="alert" style={{ marginTop: 14 }}>
          <span>{error}</span>
        </div>
      ) : null}

      <section data-el="ditado-limpeza">
        <h3>Quanto o ZumZum arruma o texto</h3>
        <div className="seg" role="radiogroup" aria-label="Quanto o ZumZum arruma o texto">
          {CLEANUP_OPTIONS.map((option) => (
            <button key={option.value} type="button" role="radio" aria-checked={preferences.cleanup === option.value} className={preferences.cleanup === option.value ? "seg-item on" : "seg-item"} onClick={() => void save({ cleanup: option.value })}>
              <b>{option.title}</b>
              <span className="small muted">{option.hint}</span>
            </button>
          ))}
        </div>
      </section>

      <section data-el="ditado-estilos">
        <h3>Estilo em cada tipo de app</h3>
        <div className="style-rows">
          {CATEGORY_ROWS.map((row) => (
            <label key={row.category} className="style-row">
              <span>
                <b>{row.title}</b>
                <span className="small muted"> {row.examples}</span>
              </span>
              <select className="btn ghost sm" value={preferences.styles[row.category]} onChange={(event) => void save({ styles: { ...preferences.styles, [row.category]: event.target.value as DictationStyle } })}>
                {(Object.keys(STYLE_LABELS) as DictationStyle[]).map((style) => (
                  <option key={style} value={style}>
                    {STYLE_LABELS[style]}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </section>

      <section data-el="ditado-dicionario">
        <h3>Dicionário</h3>
        <p className="small muted">Nomes, siglas e jargões que o ZumZum deve escrever do seu jeito. O glossário dos seus times também vale.</p>
        {preferences.dictionary.length > 0 ? (
          <div className="chips" style={{ marginTop: 8 }}>
            {preferences.dictionary.map((entry) => (
              <span key={entry} className="chip">
                {entry}
                <button type="button" aria-label={`Tirar ${entry} do dicionário`} onClick={() => void save({ dictionary: preferences.dictionary.filter((existing) => existing !== entry) })}>
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <form className="row" style={{ marginTop: 8 }} onSubmit={addWord}>
          <input className="field" style={{ flex: 1 }} value={word} maxLength={DICTATION_LIMITS.wordChars} placeholder="HubSpot, OMS, Tainá" onChange={(event) => setWord(event.target.value)} aria-label="Palavra nova" />
          <button type="submit" className="btn" disabled={!word.trim() || preferences.dictionary.length >= DICTATION_LIMITS.dictionaryWords}>
            Adicionar
          </button>
        </form>
      </section>

      <section data-el="ditado-atalhos">
        <h3>Atalhos de texto</h3>
        <p className="small muted">Fale o atalho e o ZumZum cola o texto inteiro. Bom para link de agenda, assinatura e resposta que você manda sempre.</p>
        {preferences.snippets.length > 0 ? (
          <ul className="snippets">
            {preferences.snippets.map((entry) => (
              <li key={entry.trigger}>
                <span className="chip g">{entry.trigger}</span>
                <span className="snippet-text">{entry.text}</span>
                <button type="button" className="btn ghost xs" onClick={() => void save({ snippets: preferences.snippets.filter((existing) => existing.trigger !== entry.trigger) })}>
                  Tirar
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <form className="stack" style={{ marginTop: 8, gap: 8 }} onSubmit={addSnippet}>
          <input className="field" value={snippet.trigger} maxLength={DICTATION_LIMITS.triggerChars} placeholder="Quando eu falar: minha agenda" onChange={(event) => setSnippet({ ...snippet, trigger: event.target.value })} aria-label="O que você fala" />
          <textarea className="field" rows={3} value={snippet.text} maxLength={DICTATION_LIMITS.snippetChars} placeholder="Cole isto: https://cal.com/voce" onChange={(event) => setSnippet({ ...snippet, text: event.target.value })} aria-label="O texto que entra" />
          <button type="submit" className="btn" style={{ alignSelf: "flex-start" }} disabled={!snippet.trigger.trim() || !snippet.text.trim() || preferences.snippets.length >= DICTATION_LIMITS.snippets}>
            Criar atalho
          </button>
        </form>
      </section>

      {saved ? (
        <p className="small muted" role="status" style={{ marginTop: 10 }}>
          Salvo. Vale a partir do próximo ditado.
        </p>
      ) : null}

      <section data-el="ditado-historico">
        <h3>Últimos ditados</h3>
        {history.length === 0 ? (
          <EmptyState icon={<MicIcon />} title="Nenhum ditado por aqui" el="ditados-vazio">
            O que você ditar nos próximos 30 dias fica aqui, para copiar de novo se a colagem falhar.
          </EmptyState>
        ) : (
          <ul className="dictations">
            {history.map((entry) => (
              <li key={entry.id} data-el="ditado">
                <div className="row small muted">
                  <span>
                    {dayLabel(entry.createdAt)}, {clockTime(entry.createdAt)}
                  </span>
                  {entry.app ? <span className="chip">{entry.app}</span> : null}
                  {entry.mode === "command" ? <span className="chip w">comando</span> : null}
                  <span className="sp" />
                  <button type="button" className="btn ghost xs" onClick={() => void copy(entry)}>
                    <CopyIcon />
                    <span aria-live="polite">{copiedId === entry.id ? "Copiado" : "Copiar"}</span>
                  </button>
                  <button type="button" className="btn ghost xs" data-el="apagar-ditado" onClick={() => setForgetting(entry)}>
                    Apagar
                  </button>
                </div>
                <p className="dictation-text">{entry.text}</p>
                {entry.raw !== entry.text ? (
                  <details className="raw">
                    <summary>Como você falou</summary>
                    <p className="plain-notes">{entry.raw}</p>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      {forgetting ? (
        <Modal
          title="Apagar este ditado?"
          description="O texto sai dos seus últimos ditados e não volta. O que você já colou nos apps continua lá."
          dataEl="dialogo-apagar-ditado"
          onClose={() => setForgetting(null)}
          width={440}
        >
          <div className="row" style={{ marginTop: 18, justifyContent: "flex-end" }}>
            <button type="button" className="btn ghost" data-el="cancelar-apagar-ditado" onClick={() => setForgetting(null)}>
              Cancelar
            </button>
            <button type="button" className="btn del" data-el="confirmar-apagar-ditado" disabled={forgetBusy} onClick={() => void forget(forgetting)}>
              {forgetBusy ? "Apagando" : "Apagar ditado"}
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
