"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client-api";
import type { PreparedEvent } from "@/lib/meeting-prep";
import type { ClientPersonalFolder } from "./meeting-types";
import type { NewRecording } from "./RecorderProvider";

const AUTOSAVE_MILLISECONDS = 800;

export type MeetingPrepStart = {
  event: PreparedEvent;
  initialOnEnd: { chosen: boolean; folderId: string };
  initialFolders: ClientPersonalFolder[];
  initialNotes: string;
};

type Draft = { onEndChosen: boolean; onEndFolderId: string; personalFolderIds: string[]; myNotes: string };

export function useMeetingPrep({ event, initialOnEnd, initialFolders, initialNotes }: MeetingPrepStart) {
  const router = useRouter();
  const [onEndFolderId, setOnEndFolderId] = useState(initialOnEnd.folderId);
  const [folderChoices, setFolderChoices] = useState(initialFolders);
  const [notes, setNotes] = useState(initialNotes);
  const [saveFailed, setSaveFailed] = useState(false);
  const draftRef = useRef<Draft>({
    onEndChosen: initialOnEnd.chosen,
    onEndFolderId: initialOnEnd.folderId,
    personalFolderIds: initialFolders.filter((folder) => folder.holdsMeeting).map((folder) => folder.id),
    myNotes: initialNotes,
  });
  const savedNotesRef = useRef(initialNotes);
  const savingRef = useRef<Promise<void>>(Promise.resolve());
  const saveUnsavedRef = useRef<() => void>(() => undefined);

  function persist(change: Partial<Draft>): Promise<void> {
    draftRef.current = { ...draftRef.current, ...change };
    const draft = draftRef.current;
    const run = savingRef.current.then(async () => {
      try {
        await api(`/api/agenda/${encodeURIComponent(event.id)}/preparation`, {
          method: "PUT",
          body: {
            title: event.title,
            startsAt: event.startsAt,
            onEndChosen: draft.onEndChosen,
            onEndFolderId: draft.onEndFolderId || null,
            personalFolderIds: draft.personalFolderIds,
            myNotes: draft.myNotes,
          },
        });
        savedNotesRef.current = draft.myNotes;
        setSaveFailed(false);
      } catch (caught) {
        if (caught instanceof ApiError && caught.code === "already-recorded") {
          router.refresh();
          return;
        }
        setSaveFailed(true);
        throw caught;
      }
    });
    savingRef.current = run.catch(() => {});
    return run;
  }

  useEffect(() => {
    const saveUnsaved = () => {
      if (notes !== savedNotesRef.current) void persist({ myNotes: notes }).catch(() => {});
    };
    saveUnsavedRef.current = saveUnsaved;
    if (notes === savedNotesRef.current) return;
    const timer = setTimeout(saveUnsaved, AUTOSAVE_MILLISECONDS);
    return () => clearTimeout(timer);
  });

  useEffect(() => {
    const leaving = () => {
      if (document.visibilityState === "hidden") saveUnsavedRef.current();
    };
    document.addEventListener("visibilitychange", leaving);
    return () => {
      document.removeEventListener("visibilitychange", leaving);
      saveUnsavedRef.current();
    };
  }, []);

  async function changeOnEnd(folderId: string): Promise<void> {
    setOnEndFolderId(folderId);
    await persist({ onEndChosen: true, onEndFolderId: folderId });
  }

  async function holdFolder(folderId: string, holds: boolean): Promise<void> {
    const current = draftRef.current.personalFolderIds.filter((id) => id !== folderId);
    await persist({ personalFolderIds: holds ? [...current, folderId] : current });
  }

  async function readyToRecord(): Promise<NewRecording> {
    await persist({ myNotes: notes });
    return {
      title: event.title,
      calendarEventId: event.id,
      onEndFolderId: draftRef.current.onEndChosen ? draftRef.current.onEndFolderId || null : undefined,
    };
  }

  return { onEndFolderId, folderChoices, setFolderChoices, notes, setNotes, saveFailed, changeOnEnd, holdFolder, readyToRecord };
}
