"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useOnPhoneScreen } from "./phone-screen";

export function useEditorScreen(startsShowing: boolean) {
  const onPhone = useOnPhoneScreen();
  const [showing, setShowing] = useState(startsShowing);
  const pushed = useRef(false);

  useEffect(() => {
    if (!onPhone) return;
    const onBack = () => {
      pushed.current = false;
      setShowing(false);
    };
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, [onPhone]);

  const show = useCallback(() => {
    setShowing(true);
    if (!onPhone || pushed.current) return;
    pushed.current = true;
    window.history.pushState(null, "", window.location.href);
    window.scrollTo(0, 0);
  }, [onPhone]);

  const hide = useCallback(() => {
    if (pushed.current) window.history.back();
    else setShowing(false);
  }, []);

  return { showing, show, hide, onPhone };
}
