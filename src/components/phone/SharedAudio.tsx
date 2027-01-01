"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, errorMessage } from "@/lib/client-api";
import { haptic } from "@/lib/haptics";
import { flushSealedParts } from "@/lib/sealed-part-queue";
import { prepareSealedOwner, type SealedOwner, writePin } from "@/lib/sealed-recording";
import { keepOpenAudio, keepSealedAudio, MAX_SHARED_AUDIO_BYTES } from "@/lib/shared-audio";
import { receiveSharedFiles } from "@/lib/shared-files";
import { type PinnedKey, safetyCode } from "@/lib/web-seal";
import { KeyChangedDialog } from "../KeyChangedDialog";
import { useOrganization } from "../OrganizationProvider";
import { useRecorder } from "../RecorderProvider";
import { NoteCard } from "./note/NoteCard";
import { PhoneBack } from "./note/NoteTopBar";
import { meetingPath, usePhoneRecorder } from "./recording/PhoneRecorder";

const HOME = "/";
const ARRIVAL_PATIENCE_MS = 10_000;
const UNUSABLE_FILE = new Set(["unreadable-audio", "too-big", "empty-audio"]);
const NOTHING_ARRIVED = { kind: "problem", message: "O áudio não chegou até aqui. Compartilhe de novo.", hasAudio: false } as const;

type Step = { kind: "keeping" } | { kind: "problem"; message: string; hasAudio: boolean } | { kind: "new-key"; owner: SealedOwner; pin: PinnedKey; safety: string };

function isUnusable(error: unknown): boolean {
  return error instanceof ApiError && UNUSABLE_FILE.has(error.code);
}

export function SharedAudio() {
  const router = useRouter();
  const { phoneApp } = useOrganization();
  const { sealsRecordings } = useRecorder();
  const { close } = usePhoneRecorder();
  const waitingRef = useRef<File[]>([]);
  const [step, setStep] = useState<Step>({ kind: "keeping" });

  const keepWith = useCallback(
    async (owner: SealedOwner | null) => {
      const files = waitingRef.current;
      const meetings: string[] = [];
      for (const file of files) {
        try {
          if (owner) {
            const { meetingId, endedAt } = await keepSealedAudio(file, owner);
            close(meetingId, endedAt);
            void flushSealedParts().then(() => close(meetingId, endedAt));
            meetings.push(meetingId);
          } else {
            meetings.push(await keepOpenAudio(file));
          }
        } catch (error) {
          const last = file === files.at(-1);
          if (!isUnusable(error) || (last && meetings.length === 0)) throw error;
        }
        waitingRef.current = waitingRef.current.filter((waiting) => waiting !== file);
      }
      haptic("done");
      const [only] = meetings;
      router.replace(only && meetings.length === 1 ? meetingPath(only) : HOME);
    },
    [close, router],
  );

  const keep = useCallback(
    async (trusted?: SealedOwner) => {
      setStep({ kind: "keeping" });
      try {
        if (trusted || !sealsRecordings) {
          await keepWith(trusted ?? null);
          return;
        }
        const key = await prepareSealedOwner();
        if (key.kind === "refused") setStep({ kind: "problem", message: key.message, hasAudio: true });
        else if (key.kind === "changed") setStep({ kind: "new-key", owner: key.owner, pin: key.pin, safety: await safetyCode(key.owner.sodium, key.owner.key.publicIdentity) });
        else await keepWith(key.kind === "sealed" ? key.owner : null);
      } catch (error) {
        haptic("wrong");
        setStep({ kind: "problem", message: errorMessage(error), hasAudio: !isUnusable(error) });
      }
    },
    [keepWith, sealsRecordings],
  );

  useEffect(() => {
    const patience = setTimeout(() => {
      if (waitingRef.current.length === 0) setStep(NOTHING_ARRIVED);
    }, ARRIVAL_PATIENCE_MS);
    const stop = receiveSharedFiles({
      largestBytes: MAX_SHARED_AUDIO_BYTES,
      arriving: () => clearTimeout(patience),
      arrived: (files) => {
        waitingRef.current = files;
        if (files.length === 0) setStep(NOTHING_ARRIVED);
        else void keep();
      },
    });
    if (!stop) router.replace(HOME);
    return () => {
      clearTimeout(patience);
      stop?.();
    };
  }, [keep, router]);

  const trust = (owner: SealedOwner, pin: PinnedKey) => {
    writePin(owner.key.email, pin);
    void keep(owner);
  };

  return (
    <main className="ph-page reading ph-push" data-el="audio-compartilhado">
      <header className="ph-nav">
        <PhoneBack href={HOME} label="Voltar" />
      </header>
      <div className="ph-head">
        <h1>Áudio compartilhado</h1>
      </div>
      {step.kind === "problem" ? (
        <NoteCard title="O áudio não foi guardado" detail={step.message} tone="bad" role="alert" dataEl="audio-nao-guardado">
          <div className="ph-two">
            <Link href={HOME} className="ph-bt" data-el="ir-para-o-inicio">
              Início
            </Link>
            {step.hasAudio ? (
              <button type="button" className="ph-bt w" data-el="tentar-guardar" onClick={() => void keep()}>
                Tentar de novo
              </button>
            ) : null}
          </div>
        </NoteCard>
      ) : (
        <NoteCard title="Guardando o áudio" detail={`Deixe o ${phoneApp} aberto até terminar.`} tone="info" dataEl="guardando-o-audio" />
      )}
      {step.kind === "new-key" ? (
        <KeyChangedDialog
          safety={step.safety}
          advice="Se for diferente, não mande o áudio por aqui e avise o time."
          confirmLabel="Guardar mesmo assim"
          onConfirm={() => trust(step.owner, step.pin)}
          onClose={() => router.replace(HOME)}
        />
      ) : null}
    </main>
  );
}
