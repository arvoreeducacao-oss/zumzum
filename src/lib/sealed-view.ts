import { clockTime } from "./format";

export const SEALED_HEADING = "Esta reunião abre só no app do computador";
export const SEALED_DETAIL = "Para que só quem tem acesso consiga ler, as reuniões não abrem no navegador. Aqui você vê a hora, a duração e quem participou.";
export const SEALED_WAITING = "Gravada. O resumo sai quando o ZumZum abrir no seu computador.";
export const SILENT_HEADING = "Nenhuma fala nesta gravação";
export const SILENT_DETAIL = "O áudio chegou, mas não ouvi ninguém falar. Por isso, não há resumo nem tarefas.";
export const KEY_WAITING_HEADING = "Falta a chave desta reunião";
export const TEAM_KEY_WAITING_HEADING = "Falta a chave do time";
export const TEAM_KEY_WAITING_DETAIL = "Alguém do time precisa liberar a chave para você no app do computador. Depois disso, a reunião abre aqui sozinha.";
export const KEEP_APP_OPEN = "Deixe o ZumZum aberto no computador que gravou. A nota aparece aqui sozinha quando ficar pronta.";
export const WAITING_CHECK_MS = 15_000;
export const APP_DOWNLOAD_HREF = "/configuracoes/app";

export function sealedTitle(startedAt: string): string {
  return `Reunião das ${clockTime(startedAt)}`;
}

export function keyWaitingDetail(ownerName: string): string {
  const owner = ownerName.trim();
  if (!owner) return "A chave chega quando o ZumZum abrir no computador de quem gravou, e a reunião abre aqui sozinha.";
  return `Quem gravou foi ${owner}. A chave chega quando o ZumZum abrir no computador de ${owner.split(/\s+/)[0]}, e a reunião abre aqui sozinha.`;
}

export function lastCheckedLabel(at: string): string {
  return `Última conferida às ${clockTime(at)}`;
}

export const LINK_HEADING = "Esta reunião abre no app do computador";
export const LINK_DETAIL = "O link traz a chave da reunião. Ela abre no ZumZum do seu computador e nunca passa pelo navegador.";
export const OLD_LINK_HEADING = "Este link não abre mais a reunião";
export const OLD_LINK_DETAIL = "As reuniões agora abrem só no app, com um link que leva a chave. Peça a quem compartilhou o link novo ou acesso à reunião.";

const LINK_FRAGMENT = /^#?(k=[A-Za-z0-9_-]{43})$/;

export function linkFragment(hash: string): string | null {
  return LINK_FRAGMENT.exec(hash)?.[1] ?? null;
}

export function openInAppHref(meetingId: string, fragment: string | null = null): string {
  const href = `aveia://reuniao?id=${encodeURIComponent(meetingId)}`;
  return fragment ? `${href}#${fragment}` : href;
}

export function askAccessHref(ownerEmail: string, title: string, pageUrl: string): string {
  const subject = encodeURIComponent(`Acesso à ${title}`);
  const body = encodeURIComponent(`Oi! Abri o link desta reunião no ZumZum, mas ele não abre mais. Você pode me mandar o link novo ou me dar acesso?\n\n${pageUrl}`);
  return `mailto:${ownerEmail}?subject=${subject}&body=${body}`;
}
