"use client";

import { type KeyboardEvent, type ReactNode, type TouchEvent, useRef } from "react";
import { haptic } from "@/lib/haptics";

export type NoteTabId = "summary" | "tasks" | "transcript" | "notes";
export type NoteTab = { id: NoteTabId; label: string };

export const SUMMARY_TAB: NoteTab = { id: "summary", label: "Resumo" };
export const TASKS_TAB: NoteTab = { id: "tasks", label: "Tarefas" };
export const TRANSCRIPT_TAB: NoteTab = { id: "transcript", label: "Transcrição" };
export const NOTES_TAB: NoteTab = { id: "notes", label: "Notas" };

const SWIPE_MIN_PX = 60;
const EDGE_PX = 28;

type NoteTabsProps = { tabs: NoteTab[]; current: NoteTabId; onChange: (tab: NoteTabId) => void; children: ReactNode };

export function NoteTabs({ tabs, current, onChange, children }: NoteTabsProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const index = Math.max(0, tabs.findIndex((tab) => tab.id === current));

  function choose(next: NoteTab | undefined, focus = false) {
    if (!next || next.id === current) return;
    haptic("tap");
    onChange(next.id);
    const list = listRef.current;
    if (focus) list?.querySelector<HTMLElement>(`#tab-${next.id}`)?.focus();
    if (list && list.getBoundingClientRect().top < 0) list.scrollIntoView({ block: "start" });
  }

  function onKeyDown(event: KeyboardEvent) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    choose(tabs[(index + step + tabs.length) % tabs.length], true);
  }

  function onTouchStart(event: TouchEvent) {
    const touch = event.touches[0];
    const alone = touch && event.touches.length === 1 && touch.clientX > EDGE_PX && !(event.target instanceof Element && event.target.closest("[data-scrolls]"));
    startRef.current = alone ? { x: touch.clientX, y: touch.clientY } : null;
  }

  function onTouchEnd(event: TouchEvent) {
    const start = startRef.current;
    const touch = event.changedTouches[0];
    startRef.current = null;
    if (!start || !touch) return;
    const dx = touch.clientX - start.x;
    if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(touch.clientY - start.y) * 1.5) return;
    choose(tabs[index + (dx < 0 ? 1 : -1)]);
  }

  return (
    <>
      <div ref={listRef} className="ph-tabs" role="tablist" aria-label="O que a nota mostra" data-el="abas" onKeyDown={onKeyDown}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={tab.id === current}
            aria-controls="note-content"
            tabIndex={tab.id === current ? 0 : -1}
            className={tab.id === current ? "on" : undefined}
            data-el={`ver-${tab.id}`}
            onClick={() => choose(tab)}
          >
            <span>{tab.label}</span>
          </button>
        ))}
      </div>
      <div key={current} id="note-content" role="tabpanel" aria-labelledby={`tab-${current}`} className="ph-panel" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {children}
      </div>
    </>
  );
}
