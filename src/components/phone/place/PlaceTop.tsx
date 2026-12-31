"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/client-api";
import { PHONE_SEARCH_PATH } from "@/lib/phone-search";
import { ConfirmSheet } from "../ConfirmSheet";
import { NameSheet } from "../NameSheet";
import { NoteMenu } from "../note/NoteMenu";
import { PhoneBack } from "../note/NoteTopBar";
import { PhoneIcon } from "../PhoneIcon";
import { usePhoneToast } from "../PhoneToast";
import { useGoBack } from "../use-back";

const NAME_MAX_CHARS = 60;

type Place = { kind: "folder" | "team"; id: string; name: string };

const PLACES = {
  folder: {
    path: "/api/personal-folders",
    options: "Opções da pasta",
    rename: "Renomear pasta",
    name: "Nome da pasta",
    ends: "Excluir pasta",
    question: "Excluir esta pasta?",
    consequence: "As reuniões continuam no Início, nos times e nas outras pastas. A pasta não vai para a lixeira e não dá para desfazer.",
    ending: "Excluindo",
    ended: "Pasta excluída",
  },
  team: {
    path: "/api/folders",
    options: "Opções do time",
    rename: "Renomear time",
    name: "Nome do time",
    ends: "Arquivar time",
    question: "Arquivar este time?",
    consequence: "As reuniões continuam com quem gravou, mas saem do time, e o time sai da lista de todo mundo.",
    ending: "Arquivando",
    ended: "Time arquivado",
  },
} as const;

export function PlaceTop({ kind, id, name, canChange }: Place & { canChange: boolean }) {
  const router = useRouter();
  const toast = usePhoneToast();
  const goBack = useGoBack(PHONE_SEARCH_PATH);
  const [sheet, setSheet] = useState<"menu" | "name" | "end" | null>(null);
  const copy = PLACES[kind];
  const close = () => setSheet(null);

  async function rename(next: string) {
    await api(`${copy.path}/${id}`, { method: "PATCH", body: { name: next } });
    router.refresh();
  }

  async function end() {
    await api(`${copy.path}/${id}`, { method: "DELETE" });
    toast({ text: copy.ended });
    goBack();
  }

  return (
    <>
      <header className="ph-nav">
        <PhoneBack href={PHONE_SEARCH_PATH} label="Voltar" />
        {canChange ? (
          <div className="ph-pill ph-glass">
            <button type="button" className="ph-hit" aria-label={copy.options} aria-haspopup="menu" aria-expanded={sheet === "menu"} data-el="mais-opcoes" onClick={() => setSheet("menu")}>
              <PhoneIcon name="dots-three" size={28} />
            </button>
          </div>
        ) : null}
      </header>
      {sheet === "menu" ? (
        <NoteMenu
          label={copy.options}
          deleteLabel={copy.ends}
          items={[
            { id: "renomear", icon: "pencil-simple", label: "Renomear", run: () => setSheet("name") },
            ...(kind === "team" ? [{ id: "arquivar-time", icon: "archive" as const, label: copy.ends, run: () => setSheet("end") }] : []),
          ]}
          onDelete={kind === "folder" ? () => setSheet("end") : null}
          onClose={close}
        />
      ) : null}
      {sheet === "name" ? <NameSheet title={copy.rename} label={copy.name} initial={name} maxChars={NAME_MAX_CHARS} dataEl="folha-renomear" onSave={rename} onClose={close} /> : null}
      {sheet === "end" ? <ConfirmSheet title={copy.question} text={copy.consequence} confirm={copy.ends} busy={copy.ending} dataEl="folha-confirmar" onConfirm={end} onClose={close} /> : null}
    </>
  );
}
