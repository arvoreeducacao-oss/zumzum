"use client";

import { type AppRecording, refusalReason } from "@/lib/app-recorder";
import { useOrganization } from "../../OrganizationProvider";
import { NoteCard, type TrailStep } from "../note/NoteCard";
import { usePhoneRecorder } from "./PhoneRecorder";

export function trailAt(now: 1 | 2): TrailStep[] {
  return ["Gravada", "Enviada", "Computador", "Pronta"].map((label, index) => ({ label, state: index < now ? "done" : index === now ? "now" : "next" }));
}

export function SendingCard({ refused }: { refused: AppRecording | null }) {
  const { inApp, offline, retry, discard } = usePhoneRecorder();
  const { phoneApp } = useOrganization();
  if (refused) {
    return (
      <NoteCard title="O ZumZum não recebeu" detail={refusalReason(refused.refused ?? "") ?? "A gravação está guardada neste celular."} tone="bad" trail={trailAt(1)} role="alert" dataEl="envio-recusado">
        <div className="ph-two">
          <button type="button" className="ph-bt" data-el="apagar-gravacao" onClick={() => discard(refused.id)}>
            Apagar
          </button>
          <button type="button" className="ph-bt w" data-el="tentar-mandar" onClick={() => retry(refused.id)}>
            Tentar de novo
          </button>
        </div>
      </NoteCard>
    );
  }
  if (offline) return <NoteCard title="Vai quando a internet voltar" detail="A gravação está guardada neste celular." tone="warn" trail={trailAt(1)} dataEl="esperando-a-internet" />;
  return <NoteCard title="Enviando" detail={`Deixe o ${inApp ? phoneApp : "ZumZum"} aberto até terminar.`} tone="info" trail={trailAt(1)} dataEl="enviando" />;
}
