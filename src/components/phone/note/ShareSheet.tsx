"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import type { PendingMeeting, ShareKeyState } from "@/lib/e2e-sharing";
import { initialsOf } from "@/lib/faces";
import { countLabel } from "@/lib/format";
import { haptic } from "@/lib/haptics";
import type { ClientFolder, ClientMeeting, ClientPerson, ClientSharePerson } from "../../meeting-types";
import { usePeopleSearch } from "../../use-people-search";
import type { PhoneIconName } from "../icon-paths";
import { PhoneFace } from "../PhoneFaces";
import { PhoneIcon } from "../PhoneIcon";
import { PhoneSheet } from "../PhoneSheet";
import { usePhoneToast } from "../PhoneToast";

const SUGGESTION_LIMIT = 6;
const KEY_STATE: Record<ShareKeyState, { tone: string; text: string }> = {
  opens: { tone: "good", text: "Já abre" },
  "waits-computer": { tone: "warn", text: "Esperando o seu computador" },
  "never-signed-in": { tone: "warn", text: "Falta entrar no ZumZum" },
};

type Visibility = ClientMeeting["visibility"];
type Pane = "choices" | "team" | "people";

export type ShareSetup = { folders: ClientFolder[]; shareTranscript: boolean; keyStates: Record<string, ShareKeyState> | null };

type ShareSheetProps = {
  meeting: Pick<ClientMeeting, "id" | "visibility" | "folderId" | "ownerName" | "sharePeople">;
  title: string;
  setup: ShareSetup;
  sealed: boolean;
  addOnly: boolean;
  onClose: () => void;
};

function Radio({ on }: { on: boolean }) {
  return (
    <i className={on ? "ph-radio on" : "ph-radio"} aria-hidden="true">
      {on ? <PhoneIcon name="check" size={15} /> : null}
    </i>
  );
}

function teamHint(folder: ClientFolder): string {
  return folder.isPublic ? "Toda a empresa lê e acha pela busca" : countLabel(folder.memberCount, "pessoa", "pessoas");
}

function personName(person: ClientSharePerson): string {
  return person.name.trim() || person.email;
}

function savedText(visibility: Visibility, sealed: boolean, pending: PendingMeeting[] | undefined): string {
  if (visibility === "private") return "Só você vê esta reunião";
  const waits = sealed && (pending ?? []).some((entry) => entry.recipients.length > 0 || entry.team !== null);
  return waits ? "Salvo. Abre para os outros quando o ZumZum abrir no seu computador" : "Salvo";
}

type PeoplePaneProps = { chosen: ClientSharePerson[]; keyStates: ShareSetup["keyStates"]; disabled: boolean; onChange: (people: ClientSharePerson[]) => void };

function PeoplePane({ chosen, keyStates, disabled, onChange }: PeoplePaneProps) {
  const [query, setQuery] = useState("");
  const { settled, people } = usePeopleSearch(query);
  const chosenEmails = new Set(chosen.map((person) => person.email.toLowerCase()));
  const suggestions = people.filter((person) => person.email.trim() !== "" && !chosenEmails.has(person.email.toLowerCase())).slice(0, SUGGESTION_LIMIT);

  function pick(person: ClientPerson) {
    haptic("pick");
    onChange([...chosen, { email: person.email.toLowerCase(), name: person.name, avatarUrl: person.avatarUrl }]);
    setQuery("");
  }

  return (
    <>
      <form
        className="ph-search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          const [first] = suggestions;
          if (first) pick(first);
        }}
      >
        <PhoneIcon name="magnifying-glass" size={20} />
        <input
          type="search"
          data-el="buscar-pessoa"
          maxLength={254}
          placeholder="Nome ou e-mail"
          aria-label="Busque pelo nome ou e-mail"
          autoComplete="off"
          autoCapitalize="none"
          enterKeyHint="search"
          value={query}
          disabled={disabled}
          onChange={(event) => setQuery(event.target.value)}
        />
      </form>
      {query.trim() ? (
        <ul aria-label="Pessoas da organização" data-el="sugestoes">
          {suggestions.map((person) => (
            <li key={person.email}>
              <button type="button" className="ph-op person" data-el="sugestao" onClick={() => pick(person)}>
                <PhoneFace person={{ name: person.name || person.email, initials: initialsOf(person.name || person.email), photoUrl: person.avatarUrl, isViewer: false }} />
                <span className="ph-grow">
                  {person.name || person.email}
                  {person.name ? <small>{person.email}</small> : null}
                </span>
                <PhoneIcon name="user-plus" size={20} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <ul aria-label="Quem já está na lista" data-el="escolhidas">
          {chosen.map((person) => {
            const key = keyStates ? KEY_STATE[keyStates[person.email] ?? "waits-computer"] : null;
            return (
              <li key={person.email} className="ph-op person">
                <PhoneFace person={{ name: personName(person), initials: initialsOf(personName(person)), photoUrl: person.avatarUrl, isViewer: false }} />
                <span className="ph-grow">
                  {personName(person)}
                  {key ? (
                    <small className="state">
                      <i className={`ph-dot ${key.tone}`} aria-hidden="true" />
                      {key.text}
                    </small>
                  ) : person.name ? (
                    <small className="ph-mail">{person.email}</small>
                  ) : null}
                </span>
                {person.canRemove === false ? null : (
                  <button type="button" className="ph-hit" aria-label={`Tirar ${personName(person)}`} disabled={disabled} onClick={() => onChange(chosen.filter((other) => other.email !== person.email))}>
                    <PhoneIcon name="x" size={18} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {settled && suggestions.length === 0 ? (
        <p className="ph-note" role="status">
          {people.some((person) => chosenEmails.has(person.email.toLowerCase())) ? "Essa pessoa já está na lista." : "Ninguém da organização com esse nome ou e-mail."}
        </p>
      ) : null}
    </>
  );
}

export function ShareSheet({ meeting, title, setup, sealed, addOnly, onClose }: ShareSheetProps) {
  const router = useRouter();
  const toast = usePhoneToast();
  const { folders } = setup;
  const [visibility, setVisibility] = useState<Visibility>(meeting.visibility);
  const [folderId, setFolderId] = useState(meeting.folderId ?? folders[0]?.id ?? "");
  const [people, setPeople] = useState<ClientSharePerson[]>(meeting.sharePeople ?? []);
  const [pane, setPane] = useState<Pane>(addOnly ? "people" : "choices");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folder = folders.find((candidate) => candidate.id === folderId) ?? null;
  const linkOpens = !(sealed && visibility === "link");
  const incomplete = (visibility === "folder" && !folder) || (visibility === "people" && people.length === 0);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const result = await api<{ ok: true; pendingWraps?: PendingMeeting[] }>(`/api/meetings/${meeting.id}/share`, {
        method: "PUT",
        body: {
          visibility,
          folderId: visibility === "folder" ? folderId : null,
          shareTranscript: setup.shareTranscript,
          ...(visibility === "people" ? { emails: people.map((person) => person.email) } : {}),
        },
      });
      haptic("done");
      toast({ text: savedText(visibility, sealed, result.pendingWraps) });
      router.refresh();
      onClose();
    } catch (caught) {
      haptic("wrong");
      setError(errorMessage(caught));
      setSaving(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/n/${meeting.id}`);
      haptic("tap");
      toast({ text: "Link copiado" });
    } catch {
      setError("Não consegui copiar o link.");
    }
  }

  function choose(next: Visibility) {
    haptic("tap");
    setVisibility(next);
    setError(null);
    if (next === "people") setPane("people");
    if (next === "folder" && folders.length > 1) setPane("team");
  }

  const options: { value: Visibility; icon: PhoneIconName; title: string; hint: string | null; dataEl: string }[] = [
    { value: "private", icon: "lock", title: "Só você", hint: null, dataEl: "opcao-so-voce" },
    { value: "folder", icon: "users-three", title: "Um time", hint: folder ? `${folder.name}, ${teamHint(folder).replace(/^T/, "t")}` : "Você ainda não está em nenhum time", dataEl: "opcao-pasta" },
    { value: "people", icon: "user-plus", title: "Pessoas específicas", hint: people.length > 0 ? countLabel(people.length, "pessoa", "pessoas") : null, dataEl: "opcao-pessoas" },
    { value: "link", icon: "link-simple", title: "Quem tem o link", hint: sealed ? "O link com a chave sai pelo app do computador" : "Só gente da empresa", dataEl: "opcao-link" },
  ];
  const shown = options.filter((option) => option.value !== "link" || !sealed || meeting.visibility === "link");
  const back = pane === "choices" || addOnly ? undefined : () => setPane("choices");
  const note = pane === "team" ? "Um time" : pane === "people" ? (addOnly ? `${meeting.ownerName} escolhe quem vê. Como você participou da chamada, também pode adicionar pessoas.` : "Pessoas específicas") : title;

  return (
    <PhoneSheet title="Compartilhar" note={note} dataEl="folha-compartilhar" onBack={back} onClose={onClose}>
      {pane === "choices" ? (
        <div role="radiogroup" aria-label="Quem pode ver esta reunião" data-el="opcoes">
          {shown.map((option) => (
            <button key={option.value} type="button" role="radio" aria-checked={visibility === option.value} className="ph-op" data-el={option.dataEl} disabled={saving || (option.value === "folder" && folders.length === 0)} onClick={() => choose(option.value)}>
              <PhoneIcon name={option.icon} />
              <span className="ph-grow">
                {option.title}
                {option.hint ? <small>{option.hint}</small> : null}
              </span>
              <Radio on={visibility === option.value} />
            </button>
          ))}
        </div>
      ) : null}
      {pane === "team" ? (
        <div role="radiogroup" aria-label="Time" data-el="escolher-time">
          {folders.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              role="radio"
              aria-checked={candidate.id === folderId}
              className="ph-op"
              onClick={() => {
                haptic("tap");
                setFolderId(candidate.id);
                setPane("choices");
              }}
            >
              <PhoneIcon name="users-three" />
              <span className="ph-grow">
                {candidate.name}
                <small>{teamHint(candidate)}</small>
              </span>
              <Radio on={candidate.id === folderId} />
            </button>
          ))}
        </div>
      ) : null}
      {pane === "people" ? <PeoplePane chosen={people} keyStates={sealed ? (setup.keyStates ?? {}) : null} disabled={saving} onChange={setPeople} /> : null}
      {error ? (
        <p className="ph-note bad" role="alert">
          {error}
        </p>
      ) : null}
      {pane === "team" ? null : (
        <div className="ph-act">
          {linkOpens ? (
            <button type="button" className="ph-bt press" data-el="copiar-link" onClick={() => void copyLink()}>
              <PhoneIcon name="link-simple" size={20} />
              Copiar link
            </button>
          ) : null}
          <button type="button" className="ph-bt w ph-grow" data-el="salvar" disabled={saving || incomplete} onClick={() => void save()}>
            {saving ? "Salvando" : "Salvar"}
          </button>
        </div>
      )}
    </PhoneSheet>
  );
}
