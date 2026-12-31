"use client";

import { type RefObject, useEffect, useRef } from "react";
import { announceItemHold } from "@/lib/haptics";

const HOLD_MS = 420;
const HOLD_SLOP_PX = 10;

export function useHold(ref: RefObject<HTMLElement | null>, onHold: () => void): void {
  const holdRef = useRef(onHold);
  useEffect(() => {
    holdRef.current = onHold;
  }, [onHold]);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let origin: { x: number; y: number } | null = null;
    let swallowsClick = false;
    const cancel = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      origin = null;
    };
    const start = (event: TouchEvent) => {
      swallowsClick = false;
      const touch = event.touches[0];
      if (!touch || event.touches.length > 1) return cancel();
      announceItemHold();
      origin = { x: touch.clientX, y: touch.clientY };
      timer = setTimeout(() => {
        timer = null;
        swallowsClick = true;
        holdRef.current();
      }, HOLD_MS);
    };
    const move = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (origin && touch && Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > HOLD_SLOP_PX) cancel();
    };
    const click = (event: MouseEvent) => {
      if (!swallowsClick) return;
      swallowsClick = false;
      event.preventDefault();
      event.stopPropagation();
    };
    const end = (event: TouchEvent) => {
      if (swallowsClick && event.cancelable) event.preventDefault();
      cancel();
    };
    const contextMenu = (event: Event) => event.preventDefault();
    element.addEventListener("touchstart", start, { passive: true });
    element.addEventListener("touchmove", move, { passive: true });
    element.addEventListener("touchend", end, { passive: false });
    element.addEventListener("touchcancel", cancel);
    element.addEventListener("click", click, true);
    element.addEventListener("contextmenu", contextMenu);
    return () => {
      cancel();
      element.removeEventListener("touchstart", start);
      element.removeEventListener("touchmove", move);
      element.removeEventListener("touchend", end);
      element.removeEventListener("touchcancel", cancel);
      element.removeEventListener("click", click, true);
      element.removeEventListener("contextmenu", contextMenu);
    };
  }, [ref]);
}
