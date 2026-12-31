"use client";

import { useEffect, useState } from "react";
import { elapsedClock } from "@/lib/format";
import { type RecordingClock, recordedMsAt } from "@/lib/recording-clock";

const TICK_MS = 500;

export function RecordedTime({ clock }: { clock: RecordingClock }) {
  const [now, setNow] = useState(() => Date.now());
  const running = clock.runningSince !== null;
  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, TICK_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [running]);
  return <>{elapsedClock(Math.floor(recordedMsAt(clock, now) / 1000))}</>;
}
