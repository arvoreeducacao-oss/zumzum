import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { ConnectorConsent } from "@/components/ConnectorConsent";
import { CheckIcon, CloseIcon, LinkIcon, Logo, WarningIcon } from "@/components/icons";
import { publicBaseUrlFromHeaders } from "@/lib/config";
import { wantsConnector } from "@/lib/connectors";
import { initialsOf } from "@/lib/identity";
import { identifyRedirect, oauthClientKey } from "@/lib/oauth/clients";
import { type AuthorizationRequest, parseAuthorizationRequest } from "@/lib/oauth/codes";
import { MCP_PATH } from "@/lib/oauth/metadata";
import { requireCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Permitir assistente" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const DECISION_FIELDS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "resource"];

function singleValued(raw: Record<string, string | string[] | undefined>): URLSearchParams | null {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(raw)) {
    if (Array.isArray(value)) return null;
    if (value !== undefined) params.set(name, value);
  }
  return params;
}

function Brand() {
  return (
    <span className="consent-brand" data-el="marca">
      <Logo size={34} />
      <span>ZumZum</span>
    </span>
  );
}

function InvalidRequest() {
  return (
    <main className="consent">
      <div className="consent-card" data-el="cartao">
        <Brand />
        <span className="consent-alert" data-el="icone-erro">
          <WarningIcon />
        </span>
        <h1 data-el="titulo">Este link não vale</h1>
        <p className="consent-lede" data-el="texto">
          Ele veio de um app que o ZumZum não conhece, ou já foi usado. Volte ao assistente e conecte de novo.
        </p>
        <div className="consent-actions">
          <Link className="btn lg" href="/" data-el="ir-para-o-aveia">
            Ir para o ZumZum
          </Link>
        </div>
        <p className="small consent-note" data-el="codigo">
          Código: invalid_request
        </p>
      </div>
    </main>
  );
}

function decisionFields(params: URLSearchParams) {
  return DECISION_FIELDS.flatMap((name) => {
    const value = params.get(name);
    return value === null ? [] : [<input key={name} type="hidden" name={name} value={value} />];
  });
}

function Consent({ request, params, user }: { request: AuthorizationRequest; params: URLSearchParams; user: Awaited<ReturnType<typeof requireCurrentUser>> }) {
  const identity = identifyRedirect(request.redirectUri);
  const where = identity.isClaude ? ", no claude.ai, no Cowork e no celular" : "";
  return (
    <main className="consent">
      <div className="consent-card" data-el="cartao">
        <Brand />
        <h1 data-el="titulo">{identity.subject} quer ler o seu ZumZum</h1>
        <p className="consent-lede" data-el="texto">
          Ele vai consultar suas reuniões quando você perguntar{where}.
        </p>
        <div className="consent-scope" data-el="o-que-pode">
          <div>
            <span className="yes">
              <CheckIcon color="currentColor" />
            </span>
            <span>Lê as reuniões, notas e transcrições que você vê aqui.</span>
          </div>
          <div>
            <span className="no">
              <CloseIcon />
            </span>
            <span>Não grava, não muda e não apaga nada.</span>
          </div>
        </div>
        <div className="consent-account" data-el="conta">
          <Avatar initials={initialsOf(user.name)} avatarUrl={user.avatarUrl} className="av g" />
          <div>
            <b>{user.name}</b>
            <span className="small muted">{user.email}</span>
          </div>
        </div>
        <div className="consent-return" data-el="destino">
          <LinkIcon />
          <span>
            Depois do Permitir, você volta para <b>{identity.host}</b>
          </span>
        </div>
        <form className="consent-actions" method="post" action="/oauth/authorize/decision">
          {decisionFields(params)}
          <button type="submit" className="btn primary lg" name="decision" value="allow" data-el="permitir">
            Permitir
          </button>
          <button type="submit" className="btn ghost lg" name="decision" value="deny" data-el="agora-nao">
            Agora não
          </button>
        </form>
        <p className="small consent-note" data-el="como-desligar">
          Para desligar, vá em Configurações, Assistente de IA.
        </p>
      </div>
    </main>
  );
}

export default async function AuthorizePage({ searchParams }: { searchParams: SearchParams }) {
  const params = singleValued(await searchParams);
  const baseUrl = publicBaseUrlFromHeaders(await headers(), "http://localhost:3000");
  const request = params ? parseAuthorizationRequest(params, oauthClientKey(), `${baseUrl}${MCP_PATH}`) : null;
  if (!params || !request) return <InvalidRequest />;
  const user = await requireCurrentUser();
  if (wantsConnector(user, request.redirectUri)) {
    const authorization = Object.fromEntries(DECISION_FIELDS.flatMap((name) => {
      const value = params.get(name);
      return value === null ? [] : [[name, value]];
    }));
    const identity = identifyRedirect(request.redirectUri);
    return <ConnectorConsent authorization={authorization} clientName={request.client.name || identity.name} host={identity.host} redirectUri={request.redirectUri} state={request.state} />;
  }
  return <Consent request={request} params={params} user={user} />;
}
