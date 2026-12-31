"use client";

import { useEffect } from "react";
import { keyboardInset } from "@/lib/keyboard-inset";

const CLOSED_SLACK_PX = 1;
const GAP_ABOVE_KEYBOARD_PX = 14;

function setPixels(root: HTMLElement, name: string, value: number): void {
  if (value > 0) root.style.setProperty(name, `${value}px`);
  else root.style.removeProperty(name);
}

export function useKeyboardInset(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const missesSystemBar = /Android/.test(navigator.userAgent);
    let systemBar = 0;
    const measure = () => {
      const windowHeight = window.innerHeight;
      if (missesSystemBar && windowHeight - viewport.height <= CLOSED_SLACK_PX) systemBar = Math.round(parseFloat(getComputedStyle(root).getPropertyValue("--ph-safe-bottom")) || 0);
      const { open, keys, pan } = keyboardInset({ windowHeight, height: viewport.height, offsetTop: viewport.offsetTop, scale: viewport.scale, systemBar });
      setPixels(root, "--ph-keys", keys);
      setPixels(root, "--ph-pan", pan);
      setPixels(root, "--ph-bottom", open ? GAP_ABOVE_KEYBOARD_PX : 0);
    };
    measure();
    viewport.addEventListener("resize", measure);
    viewport.addEventListener("scroll", measure);
    return () => {
      viewport.removeEventListener("resize", measure);
      viewport.removeEventListener("scroll", measure);
      setPixels(root, "--ph-keys", 0);
      setPixels(root, "--ph-pan", 0);
      setPixels(root, "--ph-bottom", 0);
    };
  }, []);
}
