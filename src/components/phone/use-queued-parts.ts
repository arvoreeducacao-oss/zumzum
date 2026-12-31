"use client";

import { useEffect, useMemo, useState } from "react";
import { listQueuedChunks } from "@/lib/chunk-queue";
import { listSealedParts } from "@/lib/sealed-part-queue";
import { useRecorder } from "../RecorderProvider";
import { usePhoneRecorder } from "./recording/PhoneRecorder";

const NOWHERE: ReadonlySet<string> = new Set();

export function useMeetingsOnThisPhone(): ReadonlySet<string> {
  const { queuedChunks, activeMeetingId } = useRecorder();
  const { closing } = usePhoneRecorder();
  const [waiting, setWaiting] = useState<ReadonlySet<string>>(NOWHERE);
  useEffect(() => {
    if (queuedChunks === 0) return;
    let live = true;
    void Promise.all([listQueuedChunks(), listSealedParts()]).then(([chunks, parts]) => {
      if (live) setWaiting(new Set([...chunks, ...parts].map((part) => part.meetingId)));
    });
    return () => {
      live = false;
    };
  }, [queuedChunks]);
  return useMemo(() => {
    const queued = queuedChunks === 0 ? NOWHERE : waiting;
    return queued.size === 0 && closing.size === 0 ? NOWHERE : new Set([...queued, ...closing].filter((id) => id !== activeMeetingId));
  }, [queuedChunks, waiting, closing, activeMeetingId]);
}
