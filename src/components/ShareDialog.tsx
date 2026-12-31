"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { PeopleIcon } from "./icons";
import { Modal } from "./Modal";
import type { ClientFolder, ClientMeeting, ClientSharePerson } from "./meeting-types";
import { SharePeoplePicker } from "./SharePeoplePicker";

type Props = {
  meeting: ClientMeeting;
  folders: ClientFolder[];
  addOnly?: boolean;
  onClose: () => void;
};

function participantShareNote(ownerName: string): string {
  return `${ownerName} escolhe quem vê. Como você participou da chamada, também pode adicionar pessoas.`;
}

type Visibility = "private" | "folder" | "people" | "link";

export function ShareDialog({ meeting, folders, addOnly = false, onClose }: Props) {
  const router = useRouter();
  const [visibility, setVisibility] = useState<Visibility>(meeting.visibility);
  const [folderId, setFolderId] = useState<string>(meeting.folderId ?? folders[0]?.id ?? "");
  const [people, setPeople] = useState<ClientSharePerson[]>(meeting.sharePeople ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const link = typeof window === "undefined" ? `/n/${meeting.id}` : `${window.location.origin}/n/${meeting.id}`;
  const chosenFolder = folders.find((folder) => folder.id === folderId) ?? null;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await api(`/api/meetings/${meeting.id}/share`, {
        method: "PUT",
        body: {
          visibility,
          folderId: visibility === "folder" ? folderId : null,
          ...(visibility === "people" ? { emails: people.map((person) => person.email) } : {}),
        },
      });
      router.refresh();
      onClose();
    } catch (caught) {
      setError(errorMessage(caught));
      setSaving(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Não consegui copiar. Selecione o link e copie à mão.");
    }
  }

  const options: { value: Visibility; dataEl: string; title: string; hint: string }[] = [
    { value: "private", dataEl: "opcao-so-voce", title: "Só você", hint: "Ninguém mais acha, nem pela busca." },
    {
      value: "folder",
      dataEl: "opcao-pasta",
      title: "Um time",
      hint: chosenFolder
        ? chosenFolder.isPublic
          ? "O time é público: toda a empresa lê e acha pela busca."
          : `Aparece para ${chosenFolder.memberCount === 1 ? "a 1 pessoa" : `as ${chosenFolder.memberCount} pessoas`} do time e entra na busca delas.`
        : "Você ainda não está em nenhum time. Peça para quem administra o ZumZum.",
    },
    {
      value: "people",
      dataEl: "opcao-pessoas",
      title: "Pessoas específicas",
      hint: "Só quem você escolher. A nota aparece em Compartilhadas comigo de cada uma.",
    },
    {
      value: "link",
      dataEl: "opcao-link",
      title: "Quem tem o link, dentro da organização",
      hint: "Abre com o login do Google da organização. Não aparece em busca de ninguém.",
    },
  ];
  const shownOptions = addOnly ? options.filter((option) => option.value === "people") : options;

  return (
    <Modal
      title="Quem pode ver esta reunião"
      description={addOnly ? participantShareNote(meeting.ownerName) : "Vale para as notas e para a transcrição. Você troca quando quiser."}
      dataEl="dialogo-compartilhar"
      onClose={onClose}
    >
      <div role="radiogroup" aria-label="Quem pode ver esta reunião" data-el="opcoes">
        {shownOptions.map((option) => {
          const selected = visibility === option.value;
          const disabled = option.value === "folder" && folders.length === 0;
          return (
            <label key={option.value} className={selected ? "opt on" : "opt"} data-el={option.dataEl} style={disabled ? { opacity: 0.6 } : undefined}>
              <input
                type="radio"
                name="visibilidade"
                className="sr-only"
                value={option.value}
                checked={selected}
                disabled={disabled}
                onChange={() => setVisibility(option.value)}
              />
              <span className="radio" />
              <div className="opt-text">
                <div className="t">{option.title}</div>
                <div className="s">{option.hint}</div>
                {option.value === "folder" && folders.length > 0 ? (
                  <span className="select-with-icon share-team">
                    <PeopleIcon size={14} />
                    <select
                      className="btn"
                      data-el="escolher-pasta"
                      aria-label="Time"
                      title={chosenFolder?.name}
                      value={folderId}
                      onChange={(event) => {
                        setFolderId(event.target.value);
                        setVisibility("folder");
                      }}
                    >
                      {folders.map((folder) => (
                        <option key={folder.id} value={folder.id}>
                          {folder.name}
                        </option>
                      ))}
                    </select>
                  </span>
                ) : null}
                {option.value === "people" && selected ? <SharePeoplePicker chosen={people} onChange={setPeople} disabled={saving} /> : null}
              </div>
            </label>
          );
        })}
      </div>

      {error ? (
        <div className="notice r" role="alert" style={{ marginTop: 12 }}>
          <span>{error}</span>
        </div>
      ) : null}

      <div className="row wrap" style={{ marginTop: 18 }}>
        <input className="field" data-el="link" style={{ flex: 1, minWidth: 180 }} readOnly value={link.replace(/^https?:\/\//, "")} aria-label="Link da reunião" onFocus={(event) => event.target.select()} />
        <button type="button" className="btn" data-el="copiar-link" onClick={() => void copyLink()}>
          <span aria-live="polite">{copied ? "Link copiado" : "Copiar link"}</span>
        </button>
        <button type="button" className="btn primary" data-el="salvar" disabled={saving || (visibility === "folder" && !folderId) || (visibility === "people" && people.length === 0)} onClick={() => void save()}>
          {saving ? "Salvando" : "Salvar"}
        </button>
      </div>
    </Modal>
  );
}
