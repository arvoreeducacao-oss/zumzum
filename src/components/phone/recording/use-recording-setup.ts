"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/client-api";
import type { ClientFolder, ClientPersonalFolder } from "../../meeting-types";

export type RecordingSetup = { onEndFolderId: string | null; folders: ClientFolder[]; personalFolders: ClientPersonalFolder[] };

type KnownSetup = { meetingId: string; setup: RecordingSetup };

let lastKnown: KnownSetup | null = null;

export async function saveOnEnd(meetingId: string, folderId: string | null): Promise<void> {
  await api(`/api/meetings/${meetingId}`, { method: "PATCH", body: { onEndFolderId: folderId } });
}

export function useRecordingSetup(meetingId: string | null): { setup: RecordingSetup | null; reload: () => void; change: (next: Partial<RecordingSetup>) => void } {
  const [known, setKnown] = useState<KnownSetup | null>(lastKnown);
  const [asked, setAsked] = useState(0);
  const setup = known !== null && known.meetingId === meetingId ? known.setup : null;

  const keep = (next: KnownSetup) => {
    lastKnown = next;
    setKnown(next);
  };

  useEffect(() => {
    if (meetingId === null) return;
    let live = true;
    api<RecordingSetup>(`/api/meetings/${meetingId}/on-end`, { method: "GET" }).then(
      (answer) => {
        if (!live) return;
        lastKnown = { meetingId, setup: answer };
        setKnown(lastKnown);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [meetingId, asked]);

  return {
    setup,
    reload: () => setAsked((count) => count + 1),
    change: (next) => {
      if (meetingId !== null && setup !== null) keep({ meetingId, setup: { ...setup, ...next } });
    },
  };
}
