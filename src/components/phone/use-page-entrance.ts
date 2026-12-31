"use client";

import { usePathname } from "next/navigation";
import { useLayoutEffect, useRef } from "react";

const ENTRANCE = { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" };
const FADE = { opacity: [0, 1] };
const SLIDE = { ...FADE, transform: ["translateX(32px)", "none"] };

function isFixed(element: Element): boolean {
  return getComputedStyle(element).position === "fixed";
}

function holdsFixed(element: Element): boolean {
  return [...element.children].some((child) => isFixed(child) || holdsFixed(child));
}

function bringIn(page: Element): void {
  for (const part of page.children) {
    if (!isFixed(part)) part.animate(holdsFixed(part) ? FADE : SLIDE, ENTRANCE);
  }
}

export function usePageEntrance(): void {
  const pathname = usePathname();
  const last = useRef(pathname);
  useLayoutEffect(() => {
    if (last.current === pathname) return;
    last.current = pathname;
    if (document.documentElement.dataset.nav === "back" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const page = [...document.querySelectorAll(".ph-push")].findLast((candidate) => candidate.getClientRects().length > 0);
    if (page) bringIn(page);
  }, [pathname]);
}
