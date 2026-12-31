"use client";

import { useSearchParams } from "next/navigation";
import { useRef } from "react";

const VIEW_PARAM = "view";
const ASK_VIEW = "ask";

function urlWith(open: boolean): string {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set(VIEW_PARAM, ASK_VIEW);
  else url.searchParams.delete(VIEW_PARAM);
  return `${url.pathname}${url.search}`;
}

export function useAskView(): { open: boolean; show: () => void; hide: () => void } {
  const open = useSearchParams().get(VIEW_PARAM) === ASK_VIEW;
  const pushed = useRef(false);
  return {
    open,
    show: () => {
      pushed.current = true;
      window.history.pushState(null, "", urlWith(true));
    },
    hide: () => {
      if (pushed.current) window.history.back();
      else window.history.replaceState(null, "", urlWith(false));
      pushed.current = false;
    },
  };
}
