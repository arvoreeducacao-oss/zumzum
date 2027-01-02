"use client";

import { usePathname, useRouter } from "next/navigation";
import { type MouseEvent, useCallback, useEffect, useRef } from "react";

let pagesBehind = 0;

export function useNavigationTrail(): void {
  const pathname = usePathname();
  const last = useRef(pathname);
  useEffect(() => {
    if (last.current === pathname) return;
    last.current = pathname;
    pagesBehind = document.documentElement.dataset.nav === "back" ? Math.max(0, pagesBehind - 1) : pagesBehind + 1;
  }, [pathname]);
}

export function useGoBack(href: string): () => void {
  const router = useRouter();
  return useCallback(() => {
    if (pagesBehind > 0) {
      router.back();
      return;
    }
    document.documentElement.dataset.nav = "back";
    router.replace(href);
  }, [router, href]);
}

export function useFreshOnReturn(): void {
  const router = useRouter();
  useEffect(() => {
    if (document.documentElement.dataset.nav === "back") router.refresh();
  }, [router]);
}

export function useBackTo(href: string): (event: MouseEvent) => void {
  const goBack = useGoBack(href);
  return useCallback(
    (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      goBack();
    },
    [goBack],
  );
}
