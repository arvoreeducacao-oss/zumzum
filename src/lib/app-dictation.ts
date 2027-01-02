import { isToolsAppUserAgent } from "@/lib/app-recorder";

export type AppDictationView = {
  microphone: "granted" | "denied" | "undetermined";
  keyboard: boolean;
  openAccess: boolean;
  connected: boolean | null;
};

export type KeyboardPhone = "ios" | "android";

export type AppDictation = {
  version: number;
  phone?: KeyboardPhone;
  view: AppDictationView | null;
  open: () => void;
  close: () => void;
  openSettings: () => void;
};

export type KeyboardStep = { label: string; detail: string; done: boolean };

type AppWindow = Window & { toolsAppDictation?: AppDictation };

const KNOWN_VERSIONS = [1, 2];
const READY = "toolsappdictationready";
const CHANGED = "toolsappdictation";

export function appDictation(): AppDictation | null {
  if (typeof window === "undefined") return null;
  const found = (window as AppWindow).toolsAppDictation;
  return found && KNOWN_VERSIONS.includes(found.version) ? found : null;
}

export function appKeyboardPhone(): KeyboardPhone | null {
  const found = appDictation();
  return found ? (found.phone ?? "ios") : null;
}

export function expectedKeyboardPhone(userAgent: string): KeyboardPhone | null {
  if (!isToolsAppUserAgent(userAgent)) return null;
  if (/iPhone|iPad/.test(userAgent)) return "ios";
  return /Android/.test(userAgent) ? "android" : null;
}

export const appDictationView = (): AppDictationView | null => appDictation()?.view ?? null;

export function followAppDictation(notify: () => void): () => void {
  window.addEventListener(READY, notify);
  window.addEventListener(CHANGED, notify);
  return () => {
    window.removeEventListener(READY, notify);
    window.removeEventListener(CHANGED, notify);
  };
}

export function keyboardSteps(view: AppDictationView | null, phone: KeyboardPhone): KeyboardStep[] {
  const heard = view?.microphone === "granted";
  if (phone === "android") {
    return [
      { label: "Microfone", detail: "Nas Configurações, libere o Microfone em Permissões.", done: heard },
      { label: "Ditado do ZumZum", detail: "Nas Configurações, ligue o Ditado do ZumZum na lista de teclados.", done: view?.keyboard === true },
    ];
  }
  return [
    { label: "Microfone", detail: "Nos Ajustes, ligue o Microfone.", done: heard },
    { label: "Teclado do ZumZum", detail: "Nos Ajustes, toque em Teclados e ligue o ZumZum.", done: view?.keyboard === true },
    {
      label: "Acesso Total",
      detail: view?.keyboard ? "Ligue em Teclados. Depois, abra o teclado no campo acima." : "Fica em Teclados, logo abaixo do ZumZum.",
      done: view?.openAccess === true,
    },
  ];
}
