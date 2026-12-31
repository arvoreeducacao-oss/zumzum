"use client";

import { useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { EmptyState } from "./EmptyState";
import { CheckIcon, CopyIcon, KeyIcon, LaptopIcon, LockIcon, SparkIcon } from "./icons";
import { useOrganization } from "./OrganizationProvider";

type TokenEntry = { id: string; label: string; createdAt: string; lastUsedAt: string | null; oauthClient: string | null; endToEnd?: boolean };

type Props = { initialTokens: TokenEntry[]; endpoint: string };

const TOKEN_PLACEHOLDER = "<seu token>";
const COPIED_MILLISECONDS = 2000;

function describeDate(iso: string | null): string {
  if (!iso) return "nunca usado";
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(new Date(iso));
}

function describeDay(iso: string): string {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "America/Sao_Paulo" }).format(new Date(iso));
}

function configSnippet(endpoint: string, token: string): string {
  return JSON.stringify(
    { mcpServers: { zumzum: { type: "http", url: endpoint, headers: { Authorization: `Bearer ${token}` } } } },
    null,
    2,
  );
}

function commandSnippet(endpoint: string, token: string): string {
  return `claude mcp add --transport http zumzum ${endpoint} --header "Authorization: Bearer ${token}"`;
}

function CopyButton({ text, label, dataEl, withIcon = false }: { text: string; label: string; dataEl: string; withIcon?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), COPIED_MILLISECONDS);
  }

  return (
    <button type="button" className="btn sm" data-el={dataEl} aria-label={label} onClick={() => void copy()}>
      {withIcon ? <CopyIcon /> : null}
      <span aria-live="polite">{state === "copied" ? "Copiado" : state === "failed" ? "Não consegui copiar" : "Copiar"}</span>
    </button>
  );
}

function Snippet({ title, hint, text, dataEl }: { title: string; hint: string; text: string; dataEl: string }) {
  return (
    <div className="snippet" data-el={dataEl}>
      <div className="snippet-head">
        <div>
          <b>{title}</b>
          <div className="muted small">{hint}</div>
        </div>
        <CopyButton text={text} label={`Copiar: ${title}`} dataEl={`copiar-${dataEl}`} />
      </div>
      <pre className="code-block" tabIndex={0} aria-label={title}>
        {text}
      </pre>
    </div>
  );
}

export function connectedDetail(token: TokenEntry): string {
  const day = describeDay(token.createdAt);
  const how = token.endToEnd ? `Aprovado no app, lê as cifradas com o app aberto, desde ${day}` : token.oauthClient !== null ? `Pelo login, desde ${day}` : `Com token, criado em ${day}`;
  return `${how} · último uso: ${describeDate(token.lastUsedAt)}`;
}

function ConnectedRow({ token, onRemove }: { token: TokenEntry; onRemove: (tokenId: string) => void }) {
  const name = token.label || "Assistente";
  const byLogin = token.oauthClient !== null;
  const action = byLogin && !token.endToEnd ? "Desligar" : "Revogar";
  return (
    <div className="step" data-el={token.endToEnd ? "conectado-cifrado" : byLogin ? "conectado-login" : "conectado-token"}>
      <span className={byLogin ? "k on" : "k"}>{token.endToEnd ? <LockIcon /> : byLogin ? <CheckIcon color="currentColor" /> : <KeyIcon />}</span>
      <div>
        <b>{name}</b>
        <div className="muted small">{connectedDetail(token)}</div>
      </div>
      <button type="button" className="btn xs del" aria-label={`${action} ${name}`} onClick={() => onRemove(token.id)}>
        {action}
      </button>
    </div>
  );
}

export function ConnectAssistant({ initialTokens, endpoint }: Props) {
  const organization = useOrganization();
  const [tokens, setTokens] = useState<TokenEntry[]>(initialTokens);
  const [label, setLabel] = useState("");
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shownToken = freshToken ?? TOKEN_PLACEHOLDER;

  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      const created = await api<{ token: string; entry: TokenEntry }>("/api/assistant-tokens", { body: { label } });
      setFreshToken(created.token);
      setTokens((current) => [created.entry, ...current]);
      setLabel("");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setCreating(false);
    }
  }

  async function remove(tokenId: string) {
    setError(null);
    try {
      await api(`/api/assistant-tokens/${tokenId}`, { method: "DELETE" });
      setTokens((current) => current.filter((token) => token.id !== tokenId));
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  return (
    <>
      <section className="settings-card" data-el="conectar-neste-computador">
        <b className="settings-card-title">Claude Code e Claude Desktop neste computador</b>
        <p className="settings-card-hint">
          O app do ZumZum responde ao Claude no mesmo computador. As reuniões abrem no app, com a sua chave, e nada passa pelo servidor.
        </p>
        <div className="assistant-steps">
          <div className="step" data-el="passo-app">
            <span className="k">1</span>
            <div>
              <b>No app do ZumZum, abra Configurações, Assistente de IA</b>
              <div className="muted small">O app precisa estar aberto quando o Claude perguntar.</div>
            </div>
          </div>
          <div className="step" data-el="passo-programa">
            <span className="k">2</span>
            <div>
              <b>Toque em Conectar um programa e dê um nome a ele</b>
              <div className="muted small">Cada programa recebe uma chave própria. Você aprova cada um uma vez.</div>
            </div>
          </div>
          <div className="step" data-el="passo-colar">
            <span className="k">3</span>
            <div>
              <b>Cole no Claude o comando que o app mostra</b>
              <div className="muted small">Para cortar o acesso, use Revogar no app.</div>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-card" data-el="conectar-polen">
        <b className="settings-card-title">Pólen</b>
        <p className="settings-card-hint">O Pólen lê suas reuniões cifradas só enquanto o app do ZumZum está aberto no computador. Você aprova a conexão uma vez, no app.</p>
        <div className="assistant-steps">
          <div className="step" data-el="passo-endereco">
            <span className="k">1</span>
            <div>
              <b>No Pólen, adicione um conector com o endereço do ZumZum</b>
              <div className="assistant-copy">
                <code className="token-box" data-el="endereco-mcp">
                  {endpoint}
                </code>
                <CopyButton text={endpoint} label="Copiar o endereço do ZumZum" dataEl="copiar-endereco" withIcon />
              </div>
            </div>
          </div>
          <div className="step" data-el="passo-entrar">
            <span className="k">2</span>
            <div>
              <b>Entre com a sua conta</b>
              <div className="muted small">O ZumZum pede a aprovação no app do computador. Deixe o app aberto.</div>
            </div>
          </div>
          <div className="step" data-el="passo-aprovar">
            <span className="k">3</span>
            <div>
              <b>No app, confira o código e toque em Aprovar</b>
              <div className="muted small">O código no app é o mesmo que aparece no navegador.</div>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-card" data-el="quem-ve">
        <b className="settings-card-title">Quem vê o quê</b>
        <div className="assistant-steps">
          <div className="step" data-el="quem-ve-local">
            <span className="k">
              <LaptopIcon />
            </span>
            <div>
              <b>Neste computador</b>
              <div className="muted small">O app abre as reuniões e responde ao Claude. Nada passa pelo servidor.</div>
            </div>
          </div>
          <div className="step" data-el="quem-ve-polen">
            <span className="k">
              <LockIcon />
            </span>
            <div>
              <b>No Pólen</b>
              <div className="muted small">
                A cada pergunta, o app abre só o que ela pede, e o servidor repassa a resposta sem guardar. O Pólen não guarda nada que abra as suas reuniões. Com o app fechado, ele não lê as cifradas. Na dúvida, revogue em Conectados.
              </div>
            </div>
          </div>
        </div>
        <p className="settings-card-hint" data-el="claude-na-web">
          O Claude na web, no Cowork e no celular não está disponível, porque o ZumZum vai funcionar só na rede interna da {organization.name}.
        </p>
      </section>

      <section className="settings-card" data-el="assistentes-conectados">
        <b className="settings-card-title">Conectados</b>
        <p className="settings-card-hint">Desligar corta o acesso na hora.</p>
        {error ? (
          <div className="notice r" role="alert">
            <span>{error}</span>
          </div>
        ) : null}
        {tokens.length === 0 ? (
          <EmptyState icon={<SparkIcon />} title="Nenhum assistente conectado" el="assistentes-vazio">
            Conecte o Claude ou o Pólen pelos passos acima, ou gere um token para outro assistente.
          </EmptyState>
        ) : (
          <div className="settings-steps" data-el="conectados">
            {tokens.map((token) => (
              <ConnectedRow key={token.id} token={token} onRemove={(tokenId) => void remove(tokenId)} />
            ))}
          </div>
        )}
      </section>

      <details className="assistant-more" data-el="com-token" open={freshToken !== null}>
        <summary>
          <span>
            <b>Outro assistente, com token</b>
            <span className="muted small" style={{ display: "block" }}>
              Para assistente que não entra pelo login. O token aparece uma vez só e não abre as reuniões cifradas.
            </span>
          </span>
        </summary>
        <div className="assistant-more-body" data-el="conectar-assistente">
          <h3 style={{ marginTop: 0 }}>1. Gere um token</h3>
          <p className="muted small" style={{ marginTop: 0 }}>
            O token é a chave do assistente para ler o ZumZum no seu nome. Não cole em repositório nem em conversa.
          </p>
          <form className="row wrap" style={{ marginTop: 12 }} onSubmit={create}>
            <label className="sr-only" htmlFor="token-nome">
              Nome para lembrar onde o token está
            </label>
            <input
              id="token-nome"
              className="field token-name"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="Onde vai usar? Ex.: Codex no notebook"
              maxLength={120}
            />
            <button type="submit" className="btn primary" data-el="gerar-token" disabled={creating}>
              {creating ? "Gerando" : "Gerar um token"}
            </button>
          </form>
          {freshToken ? (
            <div style={{ marginTop: 14 }} role="status" data-el="token-gerado">
              <div className="notice g stack">
                <b>Token gerado</b>
                <span>Copie agora. Depois de sair desta página ele não aparece de novo.</span>
              </div>
              <div className="snippet-head" style={{ marginTop: 10 }}>
                <p className="token-box" data-el="token" style={{ flex: 1, minWidth: 0 }}>
                  {freshToken}
                </p>
                <CopyButton text={freshToken} label="Copiar o token" dataEl="copiar-token" />
              </div>
            </div>
          ) : null}

          <h3 style={{ marginTop: 24 }}>2. Aponte o assistente para o ZumZum</h3>
          <p className="muted small" style={{ marginTop: 0 }}>
            O endereço é <code className="copyable">{endpoint}</code> e a chave vai no cabeçalho <code className="copyable">Authorization</code>.
            {freshToken ? " Os trechos abaixo já estão com o seu token." : " Gere o token e os trechos abaixo saem prontos."}
          </p>
          <Snippet
            title="Claude Code, com token"
            hint="Para quem prefere não entrar pelo login."
            text={commandSnippet(endpoint, shownToken)}
            dataEl="trecho-comando"
          />
          <Snippet
            title="Arquivo .mcp.json"
            hint="Para qualquer cliente que leia esse formato."
            text={configSnippet(endpoint, shownToken)}
            dataEl="trecho-mcp-json"
          />
        </div>
      </details>
    </>
  );
}
