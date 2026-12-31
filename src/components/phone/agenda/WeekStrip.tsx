"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { countLabel } from "@/lib/format";
import type { AgendaDay, AgendaWeek } from "@/lib/phone-agenda";

const SETTLE_MS = 110;

type WeekStripProps = { weeks: AgendaWeek[]; selected: AgendaDay; onSelect: (day: AgendaDay, from: "tap" | "swipe") => void };

function dayName(day: AgendaDay): string {
  const count = day.entries.length;
  return `${day.label}${count > 0 ? `, ${countLabel(count, "reunião", "reuniões")}` : ""}`;
}

export function WeekStrip({ weeks, selected, onSelect }: WeekStripProps) {
  const stripRef = useRef<HTMLDivElement>(null);
  const placedRef = useRef(false);
  const settleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const week = weeks.findIndex((days) => days.includes(selected));

  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const left = week * strip.clientWidth;
    if (Math.abs(strip.scrollLeft - left) > 2) strip.scrollTo({ left, behavior: placedRef.current ? "smooth" : "instant" });
    placedRef.current = true;
    strip.dataset.placed = "";
  }, [week]);

  useEffect(
    () => () => {
      if (settleRef.current) clearTimeout(settleRef.current);
    },
    [],
  );

  const settle = () => {
    if (settleRef.current) clearTimeout(settleRef.current);
    settleRef.current = setTimeout(() => {
      const strip = stripRef.current;
      if (!strip || strip.clientWidth === 0) return;
      const shown = Math.round(strip.scrollLeft / strip.clientWidth);
      if (shown === week) return;
      const day = weeks[shown]?.[weeks[week]?.indexOf(selected) ?? 0];
      if (day) onSelect(day, "swipe");
    }, SETTLE_MS);
  };

  return (
    <div ref={stripRef} className="ph-weeks" role="group" aria-label="Escolher o dia" data-el="semanas" onScroll={settle}>
      {weeks.map((days, index) => (
        <div key={days[0]?.key ?? index} className="ph-week" inert={index !== week}>
          {days.map((day) => (
            <button
              key={day.key}
              type="button"
              className={`${day === selected ? "on" : ""}${day.offset === 0 ? " today" : ""}`}
              aria-pressed={day === selected}
              aria-label={dayName(day)}
              data-el={`dia-${day.offset}`}
              onClick={() => onSelect(day, "tap")}
            >
              {day.weekday}
              <b className="ph-num">{day.number}</b>
              {day.entries.length > 0 ? <i /> : null}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
