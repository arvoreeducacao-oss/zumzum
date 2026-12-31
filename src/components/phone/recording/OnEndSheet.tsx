"use client";

import { useState } from "react";
import { errorMessage } from "@/lib/client-api";
import { countLabel } from "@/lib/format";
import { haptic } from "@/lib/haptics";
import type { ClientFolder } from "../../meeting-types";
import { PhoneIcon } from "../PhoneIcon";
import { PhoneSheet } from "../PhoneSheet";
import { usePhoneToast } from "../PhoneToast";

type OnEndTeam = Pick<ClientFolder, "id" | "name" | "memberCount" | "isPublic">;
type OnEndSheetProps = { folders: OnEndTeam[]; chosen: string | null; onChoose: (folderId: string | null) => Promise<void>; onClose: () => void };

export function OnEndSheet({ folders, chosen, onChoose, onClose }: OnEndSheetProps) {
  const toast = usePhoneToast();
  const [saving, setSaving] = useState(false);

  async function choose(folderId: string | null) {
    if (folderId === chosen) {
      onClose();
      return;
    }
    haptic("pick");
    setSaving(true);
    try {
      await onChoose(folderId);
      onClose();
    } catch (caught) {
      haptic("wrong");
      toast({ text: errorMessage(caught) });
      setSaving(false);
    }
  }

  const choice = (folder: OnEndTeam | null) => {
    const on = (folder?.id ?? null) === chosen;
    return (
      <button key={folder?.id ?? "private"} type="button" role="radio" aria-checked={on} className="ph-op" data-autofocus={on ? "" : undefined} data-el="ao-terminar" disabled={saving} onClick={() => void choose(folder?.id ?? null)}>
        <PhoneIcon name={folder ? "users-three" : "lock"} />
        <span className="ph-grow">
          {folder ? folder.name : "Só você"}
          {folder ? <small>{folder.isPublic ? "Toda a empresa lê e acha pela busca" : countLabel(folder.memberCount, "pessoa", "pessoas")}</small> : null}
        </span>
        <i className={on ? "ph-radio on" : "ph-radio"} aria-hidden="true">
          {on ? <PhoneIcon name="check" size={15} /> : null}
        </i>
      </button>
    );
  };

  return (
    <PhoneSheet title="Quem vê ao terminar" dataEl="quem-ve-ao-terminar" onClose={onClose}>
      <div role="radiogroup" aria-label="Quem vê ao terminar">
        {choice(null)}
        {folders.map(choice)}
      </div>
    </PhoneSheet>
  );
}
