"use client";

import { clockTime } from "@/lib/format";
import { useOfflineSince } from "./use-offline";

export function OfflineLine() {
  const since = useOfflineSince();
  if (since === null) return null;
  return (
    <p className="ph-line ph-num" role="status" data-el="sem-internet">
      <i className="ph-dot" aria-hidden="true" />
      Sem internet desde {clockTime(new Date(since).toISOString())}
    </p>
  );
}
