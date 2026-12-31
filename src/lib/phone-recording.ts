export const SHORTCUT_TOKEN_LABEL = "Atalho do iPhone";
export const SHORTCUT_FILE_PATH = "/atalho/Mandar%20pro%20Aveia.shortcut";
export const SHORTCUT_CODE_SEPARATOR = "#";

export type PhonePlatform = "ios" | "android";

export function phonePlatform(userAgent: string): PhonePlatform {
  return /android/i.test(userAgent) ? "android" : "ios";
}

export function shortcutCode(serverUrl: string, token: string): string {
  return `${serverUrl.replace(/\/+$/, "")}${SHORTCUT_CODE_SEPARATOR}${token}`;
}

const SHARE_PROBLEMS: Record<string, string> = {
  "unreadable-audio": "Não consegui ler esse arquivo de áudio. Mande a gravação do gravador do celular.",
  "too-big": "O arquivo passa de 96 MB. No gravador, escolha a qualidade compactada e mande de novo.",
  "empty-audio": "O áudio chegou vazio. Mande a gravação de novo.",
  "outro-site": "Esse envio não veio do seu celular, então o ZumZum não aceitou.",
  "e2e-required": "A sua conta só grava com criptografia, e o áudio mandado pelo celular não vai cifrado. Grave pelo ZumZum no computador.",
};

export function shareProblemMessage(code: string): string {
  return SHARE_PROBLEMS[code] ?? "Não consegui receber o áudio agora. Tente de novo.";
}
