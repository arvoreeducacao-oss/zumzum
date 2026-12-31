"use client";

import { useEffect, useRef } from "react";
import { followAppLevel, waveHeight } from "@/lib/app-recorder";

const RESTING = [0.18, 0.34, 0.62, 0.42, 0.86, 0.52, 0.3, 0.7, 1, 0.58, 0.38, 0.8, 0.48, 0.24, 0.66, 0.92, 0.54, 0.36, 0.74, 0.44, 0.26, 0.6, 0.4, 0.2];
const QUIET = 0.04;

type RecordingWaveProps = { through: "app" | "browser"; hearing: boolean; still: boolean; short?: boolean };

export function RecordingWave({ through, hearing, still, short = false }: RecordingWaveProps) {
  const waveRef = useRef<HTMLSpanElement>(null);
  const follows = through === "app" && !still;
  const bars = short ? RESTING.slice(4, 10) : RESTING;

  useEffect(() => {
    const wave = waveRef.current;
    if (!follows || !wave) return;
    const drawn = [...wave.children] as HTMLElement[];
    const heights = drawn.map(() => QUIET);
    const draw = () => {
      for (const [index, bar] of drawn.entries()) bar.style.setProperty("--h", String(heights[index]));
    };
    draw();
    return followAppLevel((level) => {
      heights.shift();
      heights.push(Math.max(waveHeight(level), QUIET));
      draw();
    });
  }, [follows]);

  const state = still ? " off" : through === "browser" && hearing ? " live" : "";
  return (
    <span ref={waveRef} className={`${short ? "ph-wave" : "ph-voice"}${state}`} aria-hidden="true">
      {bars.map((height, index) => (
        <i key={index} style={{ "--h": height, "--n": index } as React.CSSProperties} />
      ))}
    </span>
  );
}
