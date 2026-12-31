"use client";

import type { ReactNode } from "react";
import { countLabel } from "@/lib/format";
import type { NoteParticipant } from "@/lib/meeting-participants";
import type { ClientMeeting, ClientPersonalFolder } from "../../meeting-types";
import type { PhoneIconName } from "../icon-paths";
import { PhoneFaceRow } from "../PhoneFaces";
import { PhoneIcon } from "../PhoneIcon";

type Audience = Pick<ClientMeeting, "visibility" | "folderName" | "sharePeople">;

export function audienceOf(meeting: Audience): { icon: PhoneIconName; label: string } {
  if (meeting.visibility === "folder") return { icon: "users-three", label: meeting.folderName ?? "Um time" };
  if (meeting.visibility === "link") return { icon: "link-simple", label: "Quem tem o link" };
  if (meeting.visibility === "people") {
    const count = meeting.sharePeople?.length ?? 0;
    return { icon: "user-plus", label: count > 0 ? `Com ${countLabel(count, "pessoa", "pessoas")}` : "Com você" };
  }
  return { icon: "lock", label: "Só você" };
}

export function foldersLabel(folders: ClientPersonalFolder[]): string | null {
  const held = folders.filter((folder) => folder.holdsMeeting);
  const [first] = held;
  if (!first) return null;
  return held.length === 1 ? first.name : `${first.name} e mais ${held.length - 1}`;
}

type NoteHeadProps = {
  when: string;
  title: string;
  sharedBy: string | null;
  people: NoteParticipant[];
  audience: Audience;
  folders: ClientPersonalFolder[];
  onPeople: () => void;
  onShare: (() => void) | null;
  onFolder: (() => void) | null;
  children?: ReactNode;
};

export function NoteHead({ when, title, sharedBy, people, audience, folders, onPeople, onShare, onFolder, children }: NoteHeadProps) {
  const seen = audienceOf(audience);
  const folder = foldersLabel(folders);
  return (
    <header className="ph-head">
      <p className="ph-num" data-el="quando">
        {when}
      </p>
      <h1 data-el="titulo">{title || "Sem título"}</h1>
      {sharedBy ? <p data-el="quem-compartilhou">{sharedBy}</p> : null}
      <div className="ph-chips">
        {people.length > 0 ? (
          <button type="button" className="ph-chip faces" aria-haspopup="dialog" data-el="participantes" onClick={onPeople}>
            <span>
              <PhoneFaceRow people={people} />
              {countLabel(people.length, "pessoa", "pessoas")}
            </span>
          </button>
        ) : null}
        {onShare ? (
          <button type="button" className="ph-chip" aria-haspopup="dialog" aria-label={`Quem vê: ${seen.label}`} data-el="quem-ve" onClick={onShare}>
            <span>
              <PhoneIcon name={seen.icon} size={18} />
              <span className="ph-cut">{seen.label}</span>
            </span>
          </button>
        ) : null}
        {onFolder ? (
          <button type="button" className="ph-chip" aria-haspopup="dialog" aria-label={folder ? `Pasta: ${folder}` : "Guardar em pasta"} data-el="guardar-em-pasta" onClick={onFolder}>
            <span>
              <PhoneIcon name={folder ? "folder" : "folder-simple-plus"} size={folder ? 18 : 19} />
              {folder ? <span className="ph-cut">{folder}</span> : null}
            </span>
          </button>
        ) : null}
      </div>
      {children}
    </header>
  );
}
