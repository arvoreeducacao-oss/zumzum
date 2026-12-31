export type LiveInactivity = { stopMinutes: number; warningSeconds: number };

type Listener = () => void;

let current: LiveInactivity | null = null;
const listeners = new Set<Listener>();

export function publishInactivity(next: LiveInactivity): void {
  if (current && current.stopMinutes === next.stopMinutes && current.warningSeconds === next.warningSeconds) return;
  current = { stopMinutes: next.stopMinutes, warningSeconds: next.warningSeconds };
  listeners.forEach((listener) => listener());
}

export function subscribeInactivity(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishedInactivity(): LiveInactivity | null {
  return current;
}

export function resolveInactivity(fromServer: LiveInactivity, published: LiveInactivity | null): LiveInactivity {
  return published ?? fromServer;
}

export function resetPublishedInactivity(): void {
  current = null;
}
