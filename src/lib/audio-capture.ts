export type BrowserTraits = { userAgent: string; chromium: boolean; touchPoints: number };

export type BrowserRecording = { kind: "mic-and-tab" } | { kind: "mic-only" } | { kind: "app-only"; browserSubject: string };

export function isMobileDevice({ userAgent, touchPoints }: Pick<BrowserTraits, "userAgent" | "touchPoints">): boolean {
  if (/\b(Android|iPhone|iPad|iPod|Mobile)\b/.test(userAgent)) return true;
  return /\bMacintosh\b/.test(userAgent) && touchPoints > 1;
}

export function browserSubject(userAgent: string): string {
  if (/\b(Firefox|Zen|LibreWolf|Waterfox|Floorp)\/\d/i.test(userAgent)) return "O Firefox";
  if (/\bVersion\/\d.*\bSafari\/\d/.test(userAgent)) return "O Safari";
  return "Este navegador";
}

export function browserRecording(traits: BrowserTraits): BrowserRecording {
  if (isMobileDevice(traits)) return { kind: "mic-only" };
  if (traits.chromium) return { kind: "mic-and-tab" };
  return { kind: "mic-only" };
}

export function desktopSystemName(userAgent: string, platform: string): "Mac" | "Windows" | "Linux" | null {
  if (/Macintosh|Mac OS X/i.test(userAgent) || /^Mac/i.test(platform)) return "Mac";
  if (/Windows/i.test(userAgent) || /^Win/i.test(platform)) return "Windows";
  if (/Linux|X11/i.test(userAgent) && !/Android/i.test(userAgent)) return "Linux";
  return null;
}

export function isAppleMobileUserAgent(userAgent: string): boolean {
  return /\b(iPhone|iPad|iPod)\b/.test(userAgent);
}

function errorName(error: unknown): string {
  if (typeof error === "object" && error !== null && "name" in error && typeof error.name === "string") return error.name;
  return "";
}

export function microphoneErrorMessage(error: unknown, userAgent: string): string {
  const name = errorName(error);
  if (name === "NotFoundError" || name === "OverconstrainedError") return "Não achei nenhum microfone neste aparelho.";
  if (name === "NotReadableError" || name === "AbortError") return "Outro app está usando o microfone. Feche o outro app e tente de novo.";
  if (isAppleMobileUserAgent(userAgent)) {
    const device = /\biPad\b/.test(userAgent) ? "iPad" : "iPhone";
    return `O ${device} não liberou o microfone. Toque em Tentar de novo e escolha Permitir. Se o aviso não aparecer, abra Ajustes > Apps > Safari > Microfone e escolha Perguntar.`;
  }
  return "O navegador não liberou o microfone. Libere nas permissões do site e tente de novo.";
}

export function microphoneCutMessage(traits: Pick<BrowserTraits, "userAgent" | "touchPoints">): string {
  if (isMobileDevice(traits)) return "O celular cortou o microfone. Deixe o ZumZum aberto e a tela ligada até terminar, e toque em Tentar de novo para voltar a gravar.";
  return "O microfone parou de mandar som. Confira se ele continua ligado e clique em Tentar de novo.";
}

export const TAB_CUT_MESSAGE = "A aba da reunião parou de mandar som. Escolha a aba de novo para o ZumZum continuar ouvindo quem está do outro lado.";

export function sourcesWithoutEnded<Source extends string>(sources: Source[], ended: Source): Source[] {
  return sources.filter((source) => source !== ended);
}
