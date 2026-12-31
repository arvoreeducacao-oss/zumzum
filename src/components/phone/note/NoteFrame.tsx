"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { haptic } from "@/lib/haptics";
import type { NoteParticipant } from "@/lib/meeting-participants";
import type { ClientMeeting, ClientPersonalFolder } from "../../meeting-types";
import { FolderSheet } from "../FolderSheet";
import { usePhoneToast } from "../PhoneToast";
import { NoteCard } from "./NoteCard";
import { NoteHead } from "./NoteHead";
import { NoteMenu, type NoteMenuItem } from "./NoteMenu";
import { NoteTopBar } from "./NoteTopBar";
import { PeopleSheet } from "./PeopleSheet";
import { ShareSheet, type ShareSetup } from "./ShareSheet";

type Sheet = "menu" | "share" | "folder" | "people";

export type NoteFrameProps = {
  meeting: ClientMeeting;
  title: string;
  when: string;
  isOwner: boolean;
  canShare: boolean;
  canManagePeople: boolean;
  sealed: boolean;
  sharedBy: string | null;
  people: NoteParticipant[];
  personalFolders: ClientPersonalFolder[];
  share: ShareSetup;
  openShare?: boolean;
  menu?: { before: NoteMenuItem[]; after: NoteMenuItem[] };
  bottom?: ReactNode;
  children: ReactNode;
};

const NO_ITEMS: NoteMenuItem[] = [];

export function NoteFrame({ meeting, title, when, isOwner, canShare, canManagePeople, sealed, sharedBy, people, personalFolders, share, openShare = false, menu, bottom, children }: NoteFrameProps) {
  const router = useRouter();
  const toast = usePhoneToast();
  const mayShare = canShare && !meeting.inTrash;
  const [sheet, setSheet] = useState<Sheet | null>(openShare && mayShare ? "share" : null);
  const [restoring, setRestoring] = useState(false);
  const close = () => setSheet(null);
  const files = !meeting.inTrash;
  const mayDelete = isOwner && !meeting.inTrash && meeting.state !== "recording";

  useEffect(() => {
    if (!openShare) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("compartilhar");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [openShare]);

  async function restore() {
    setRestoring(true);
    try {
      await api(`/api/meetings/${meeting.id}/restore`, { method: "POST" });
      haptic("done");
      router.refresh();
    } catch (caught) {
      haptic("wrong");
      toast({ text: errorMessage(caught), action: { label: "Tentar de novo", run: () => void restore() } });
    } finally {
      setRestoring(false);
    }
  }

  async function moveToTrash() {
    try {
      await api(`/api/meetings/${meeting.id}`, { method: "DELETE" });
      haptic("tap");
      toast({ text: "A reunião foi para a lixeira", action: { label: "Desfazer", run: () => void restore() } });
      router.push("/");
      router.refresh();
    } catch (caught) {
      haptic("wrong");
      toast({ text: errorMessage(caught), action: { label: "Tentar de novo", run: () => void moveToTrash() } });
    }
  }

  const items: NoteMenuItem[] = [
    ...(menu?.before ?? NO_ITEMS),
    ...(files ? [{ id: "opcao-pasta", icon: "folder" as const, label: "Guardar em pasta", opens: true, run: () => setSheet("folder") }] : []),
    ...(people.length > 0 ? [{ id: "opcao-pessoas", icon: "users" as const, label: "Pessoas", count: people.length, opens: true, run: () => setSheet("people") }] : []),
    ...(menu?.after ?? NO_ITEMS),
  ];

  return (
    <main className="ph-page reading ph-push" data-el="nota">
      <NoteTopBar onShare={mayShare ? () => setSheet("share") : null} onMenu={items.length > 0 || mayDelete ? () => setSheet("menu") : null} menuOpen={sheet === "menu"} />
      <NoteHead
        when={when}
        title={title}
        sharedBy={sharedBy}
        people={people}
        audience={meeting}
        folders={personalFolders}
        onPeople={() => setSheet("people")}
        onShare={mayShare ? () => setSheet("share") : null}
        onFolder={files ? () => setSheet("folder") : null}
      />
      {meeting.inTrash ? (
        <NoteCard title="Esta reunião está na lixeira" detail="Só você vê, e nada foi apagado." tone="warn" dataEl="aviso-lixeira">
          {isOwner ? (
            <button type="button" className="ph-bt w" data-el="acao-aviso-lixeira" disabled={restoring} onClick={() => void restore()}>
              Restaurar
            </button>
          ) : null}
        </NoteCard>
      ) : null}
      {children}
      {bottom}
      {sheet === "menu" ? <NoteMenu items={items} onDelete={mayDelete ? () => void moveToTrash() : null} onClose={close} /> : null}
      {sheet === "share" ? <ShareSheet meeting={meeting} title={title} setup={share} sealed={sealed} addOnly={!isOwner} onClose={close} /> : null}
      {sheet === "folder" ? <FolderSheet meetingId={meeting.id} onClose={close} /> : null}
      {sheet === "people" ? <PeopleSheet people={people} meetingId={meeting.id} canManage={canManagePeople} onClose={close} /> : null}
    </main>
  );
}
