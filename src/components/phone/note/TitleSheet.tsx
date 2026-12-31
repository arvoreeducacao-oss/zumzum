"use client";

import { useRouter } from "next/navigation";
import { api } from "@/lib/client-api";
import { NameSheet } from "../NameSheet";

const TITLE_MAX_CHARS = 200;

type TitleSheetProps = { meetingId: string; title: string; onSaved: (title: string) => void; onClose: () => void };

export function TitleSheet({ meetingId, title, onSaved, onClose }: TitleSheetProps) {
  const router = useRouter();
  async function save(next: string) {
    await api(`/api/meetings/${meetingId}`, { method: "PATCH", body: { title: next } });
    onSaved(next);
    router.refresh();
  }
  return <NameSheet title="Mudar o título" label="Título da reunião" initial={title} maxChars={TITLE_MAX_CHARS} dataEl="folha-titulo" onSave={save} onClose={onClose} />;
}
