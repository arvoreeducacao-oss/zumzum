export type Haptic = "tap" | "hold" | "pick" | "done" | "wrong";

type AppWindow = Window & { toolsAppHaptic?: (kind: Haptic) => void };

export function haptic(kind: Haptic): void {
  if (typeof window === "undefined") return;
  try {
    (window as AppWindow).toolsAppHaptic?.(kind);
  } catch {}
}

export function announceItemHold(): void {
  window.dispatchEvent(new Event("itemhold"));
}
