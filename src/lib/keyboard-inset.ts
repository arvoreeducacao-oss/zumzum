const KEYBOARD_MIN_PX = 80;

export type VisibleArea = { windowHeight: number; height: number; offsetTop: number; scale: number; systemBar: number };

export function keyboardInset({ windowHeight, height, offsetTop, scale, systemBar }: VisibleArea): { open: boolean; keys: number; pan: number } {
  if (scale !== 1) return { open: false, keys: 0, pan: 0 };
  const pan = Math.max(0, Math.round(offsetTop));
  if (windowHeight - height <= KEYBOARD_MIN_PX) return { open: false, keys: 0, pan };
  return { open: true, keys: Math.max(0, Math.round(windowHeight - height - offsetTop)) + systemBar, pan };
}
