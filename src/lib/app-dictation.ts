export type AppDictationView = {
  microphone: "granted" | "denied" | "undetermined";
  keyboard: boolean;
  openAccess: boolean;
  connected: boolean | null;
};

export type AppDictation = {
  version: number;
  view: AppDictationView | null;
  open: () => void;
  close: () => void;
  openSettings: () => void;
};

export type KeyboardStep = { label: string; detail: string; done: boolean };

type AppWindow = Window & { toolsAppDictation?: AppDictation };

const KNOWN_VERSION = 1;
const READY = "toolsappdictationready";
const CHANGED = "toolsappdictation";

export function appDictation(): AppDictation | null {
  if (typeof window === "undefined") return null;
  const found = (window as AppWindow).toolsAppDictation;
  return found?.version === KNOWN_VERSION ? found : null;
}

export const hasAppKeyboard = (): boolean => appDictation() !== null;

export const appDictationView = (): AppDictationView | null => appDictation()?.view ?? null;

export function followAppDictation(notify: () => void): () => void {
  window.addEventListener(READY, notify);
  window.addEventListener(CHANGED, notify);
  return () => {
    window.removeEventListener(READY, notify);
    window.removeEventListener(CHANGED, notify);
  };
}

export function keyboardSteps(view: AppDictationView | null): KeyboardStep[] {
  return [
    { label: "Microfone", detail: "Nos Ajustes, ligue o Microfone.", done: view?.microphone === "granted" },
    { label: "Teclado do ZumZum", detail: "Nos Ajustes, toque em Teclados e ligue o ZumZum.", done: view?.keyboard === true },
    {
      label: "Acesso Total",
      detail: view?.keyboard ? "Ligue em Teclados. Depois, abra o teclado no campo acima." : "Fica em Teclados, logo abaixo do ZumZum.",
      done: view?.openAccess === true,
    },
  ];
}
