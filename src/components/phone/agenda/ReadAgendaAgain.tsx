"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

export function ReadAgendaAgain() {
  const router = useRouter();
  const [reading, startReading] = useTransition();
  return (
    <button type="button" className="ph-bt w" data-el="tentar-de-novo" disabled={reading} onClick={() => startReading(() => router.refresh())}>
      {reading ? "Lendo a agenda" : "Tentar de novo"}
    </button>
  );
}
