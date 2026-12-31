"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { haptic } from "@/lib/haptics";
import { openedRow, opensOnlyWithKey, type PhoneRow, type PhoneRowGroup, type RowHit } from "@/lib/phone-row";
import { useBrowserKeys } from "../BrowserKeys";
import { FolderSheet } from "./FolderSheet";
import { MeetingRowContent } from "./MeetingRowContent";
import { openingWith } from "./opening";
import { usePhoneToast } from "./PhoneToast";
import { KeptRecording } from "./recording/KeptRecording";
import { usePhoneRecorder } from "./recording/PhoneRecorder";
import { RowMenu } from "./RowMenu";
import { useSealedPreview } from "./SealedPreviews";
import { useHold } from "./use-hold";

type Held = { row: PhoneRow; hit: RowHit | null; top: number };
type Viewer = { name: string; email: string };

function MeetingRow({ row, viewer, hit, onHold }: { row: PhoneRow; viewer: Viewer; hit: RowHit | null; onHold: (held: Held) => void }) {
  const itemRef = useRef<HTMLLIElement>(null);
  const { state } = useBrowserKeys();
  const needsKey = opensOnlyWithKey(row) && state.kind !== "off";
  const found = useSealedPreview(row.id, needsKey && state.kind === "linked");
  const preview = needsKey ? (state.kind === "failed" ? ({ state: "failed" } as const) : found) : null;
  const shown = preview?.state === "open" ? openedRow(row, preview.preview, viewer) : row;
  const open = () => {
    haptic("hold");
    onHold({ row: shown, hit, top: itemRef.current?.getBoundingClientRect().top ?? 0 });
  };
  useHold(itemRef, open);
  const href = `/n/${row.id}`;
  return (
    <li ref={itemRef} className="ph-li">
      <Link href={href} className="ph-row" data-el="reuniao-linha" onClick={() => openingWith(href, { note: { title: row.sealed ? null : row.title, canShare: row.canShare } })}>
        <MeetingRowContent row={shown} preview={preview} hit={hit} />
      </Link>
      <button type="button" className="ph-more" aria-label={`Opções da reunião ${shown.title}`} aria-haspopup="menu" data-el="reuniao-mais" onClick={open}>
        Opções
      </button>
    </li>
  );
}

export type MeetingGroup = PhoneRowGroup & { lead?: ReactNode };

type MeetingGroupsProps = { groups: MeetingGroup[]; viewer: Viewer; hits?: ReadonlyMap<string, RowHit>; empty?: ReactNode; inTrash?: boolean };

export function MeetingGroups({ groups, viewer, hits, empty = null, inTrash = false }: MeetingGroupsProps) {
  const router = useRouter();
  const toast = usePhoneToast();
  const { waiting } = usePhoneRecorder();
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [held, setHeld] = useState<Held | null>(null);
  const [filing, setFiling] = useState<string | null>(null);
  const shown = groups.map((group) => ({ ...group, rows: group.rows.filter((row) => !removed.has(row.id)) })).filter((group) => group.rows.length > 0 || group.lead);

  function hide(id: string, hidden: boolean) {
    setRemoved((current) => {
      const next = new Set(current);
      if (hidden) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function copyLink(row: PhoneRow) {
    setHeld(null);
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/n/${row.id}`);
      haptic("tap");
      toast({ text: "Link copiado" });
    } catch {
      haptic("wrong");
      toast({ text: "Não consegui copiar o link." });
    }
  }

  async function restore(row: PhoneRow) {
    try {
      await api(`/api/meetings/${row.id}/restore`, { method: "POST" });
      hide(row.id, false);
      haptic("tap");
      router.refresh();
    } catch (caught) {
      haptic("wrong");
      toast({ text: errorMessage(caught) });
    }
  }

  async function moveToTrash(row: PhoneRow) {
    setHeld(null);
    hide(row.id, true);
    try {
      await api(`/api/meetings/${row.id}`, { method: "DELETE" });
      haptic("tap");
      toast({ text: "A reunião foi para a lixeira", action: { label: "Desfazer", run: () => void restore(row) } });
    } catch (caught) {
      hide(row.id, false);
      haptic("wrong");
      toast({ text: errorMessage(caught) });
    }
  }

  async function takeOutOfTrash(row: PhoneRow) {
    setHeld(null);
    hide(row.id, true);
    try {
      await api(`/api/meetings/${row.id}/restore`, { method: "POST" });
      haptic("done");
      toast({ text: "A reunião voltou para as suas listas" });
      router.refresh();
    } catch (caught) {
      hide(row.id, false);
      haptic("wrong");
      toast({ text: errorMessage(caught) });
    }
  }

  return (
    <>
      {shown.length === 0 ? (
        empty
      ) : (
        <div data-el="reunioes">
          {shown.map((group) => (
            <section key={group.key} aria-label={group.label}>
              <h2 className="ph-sec">{group.label}</h2>
              <ul>
                {group.lead}
                {group.rows.map((row) => {
                  const recording = waiting.find((candidate) => candidate.meetingId === row.id);
                  return recording ? <KeptRecording key={row.id} recording={recording} row={row} /> : <MeetingRow key={row.id} row={row} viewer={viewer} hit={hits?.get(row.id) ?? null} onHold={setHeld} />;
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
      {held ? (
        <RowMenu
          row={held.row}
          hit={held.hit}
          top={held.top}
          onClose={() => setHeld(null)}
          onCopy={() => void copyLink(held.row)}
          onFolder={() => {
            setFiling(held.row.id);
            setHeld(null);
          }}
          onDelete={() => void moveToTrash(held.row)}
          onRestore={inTrash ? () => void takeOutOfTrash(held.row) : null}
        />
      ) : null}
      {filing ? <FolderSheet meetingId={filing} onClose={() => setFiling(null)} /> : null}
    </>
  );
}
