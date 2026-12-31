"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { SearchIcon } from "./icons";
import { QuickSearch } from "./QuickSearch";

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable;
}

function subscribeToNothing(): () => void {
  return () => {};
}

function shortcutLabel(): string {
  return /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";
}

type SearchBoxProps = { onOpen: () => void; variant?: "side" | "mobile"; leading?: React.ReactNode; trailing?: React.ReactNode };

export function SearchBox({ onOpen, variant = "side", leading, trailing }: SearchBoxProps) {
  const [open, setOpen] = useState(false);
  const shortcut = useSyncExternalStore(subscribeToNothing, shortcutLabel, () => "⌘K");

  useEffect(() => {
    if (variant !== "side") return;
    const onKeyDown = (event: KeyboardEvent) => {
      const commandK = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k";
      const slash = event.key === "/" && !event.metaKey && !event.ctrlKey && !isTyping(event.target);
      if (!commandK && !slash) return;
      event.preventDefault();
      setOpen(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [variant]);

  if (variant === "mobile") {
    return (
      <>
        <div className="m-search" data-el="busca">
          {leading}
          <button
            type="button"
            className="m-search-field"
            data-el="nav-buscar-celular"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => {
              onOpen();
              setOpen(true);
            }}
          >
            Buscar nas reuniões
          </button>
          {trailing}
        </div>
        {open ? <QuickSearch onClose={() => setOpen(false)} /> : null}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        className="side-search"
        data-el="nav-buscar"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          onOpen();
          setOpen(true);
        }}
      >
        <SearchIcon />
        <span className="label">Buscar</span>
        <span className="kbd-key hide-mobile" aria-hidden="true">
          {shortcut}
        </span>
      </button>
      {open ? <QuickSearch onClose={() => setOpen(false)} /> : null}
    </>
  );
}
