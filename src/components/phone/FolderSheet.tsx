"use client";

import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { FolderChoices } from "../FolderPicker";
import type { ClientPersonalFolder } from "../meeting-types";
import { PhoneSheet } from "./PhoneSheet";

export function FolderSheet({ meetingId, onClose }: { meetingId: string; onClose: () => void }) {
  const [folders, setFolders] = useState<ClientPersonalFolder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<{ folders: ClientPersonalFolder[] }>(`/api/personal-folders?meetingId=${encodeURIComponent(meetingId)}`, { method: "GET" }).then(
      (answer) => {
        if (live) setFolders(answer.folders);
      },
      (caught: unknown) => {
        if (live) setError(errorMessage(caught));
      },
    );
    return () => {
      live = false;
    };
  }, [meetingId]);
  return (
    <PhoneSheet title="Guardar em pasta" dataEl="escolher-pastas" onClose={onClose}>
      <div className="ph-folders">
        {folders ? (
          <FolderChoices meetingId={meetingId} choices={folders} onChoicesChange={(update) => setFolders((current) => update(current ?? []))} />
        ) : (
          <p className={error ? "ph-note bad" : "ph-note"} role={error ? "alert" : "status"}>
            {error ?? "Carregando suas pastas"}
          </p>
        )}
      </div>
    </PhoneSheet>
  );
}
