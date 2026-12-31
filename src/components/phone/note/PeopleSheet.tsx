"use client";

import { useRouter } from "next/navigation";
import { initialsOf } from "@/lib/faces";
import type { NoteParticipant } from "@/lib/meeting-participants";
import { receivedLabel } from "../../MeetingParticipants";
import { participantsCaption, useParticipants } from "../../use-participants";
import { PhoneFace } from "../PhoneFaces";
import { PhoneIcon } from "../PhoneIcon";
import { PhoneSheet } from "../PhoneSheet";

type PeopleSheetProps = { people: NoteParticipant[]; meetingId?: string; canManage?: boolean; upcoming?: boolean; onClose: () => void };

function tagOf(person: NoteParticipant): string | null {
  if (person.recorded) return "gravou";
  return person.added ? "adicionada" : null;
}

export function PeopleSheet({ people, meetingId, canManage = false, upcoming = false, onClose }: PeopleSheetProps) {
  const router = useRouter();
  const { listed, query, search, busy, error, suggestions, typedEmail, emptyNote, add, addFirst, remove } = useParticipants(people, meetingId, canManage);
  const close = () => {
    if (listed !== people) router.refresh();
    onClose();
  };
  return (
    <PhoneSheet title={upcoming ? "Quem vai participar" : "Quem participou"} note={participantsCaption(listed.length, upcoming, false)} dataEl="lista-participantes" onClose={close}>
      {canManage ? (
        <form
          className="ph-search"
          onSubmit={(event) => {
            event.preventDefault();
            addFirst();
          }}
        >
          <PhoneIcon name="user-plus" size={20} />
          <input
            type="text"
            maxLength={254}
            placeholder="Adicionar pelo nome ou e-mail"
            aria-label="Adicionar pessoa pelo nome ou e-mail"
            data-el="adicionar-pessoa"
            autoComplete="off"
            autoCapitalize="none"
            enterKeyHint="done"
            value={query}
            onChange={(event) => search(event.target.value)}
          />
        </form>
      ) : null}
      {error ? (
        <p className="ph-note bad" role="alert">
          {error}
        </p>
      ) : null}
      {query.trim() ? (
        <ul>
          {suggestions.map((person) => (
            <li key={person.email}>
              <button type="button" className="ph-op person" data-el="sugestao-pessoa" disabled={busy} onClick={() => void add({ email: person.email, name: person.name })}>
                <PhoneFace person={{ name: person.name, initials: initialsOf(person.name), photoUrl: person.avatarUrl, isViewer: false }} />
                <span className="ph-grow">
                  {person.name}
                  <small>{person.email}</small>
                </span>
                <PhoneIcon name="user-plus" size={20} />
              </button>
            </li>
          ))}
          {typedEmail ? (
            <li>
              <button type="button" className="ph-op" data-el="adicionar-email" disabled={busy} onClick={() => void add({ email: typedEmail, name: "" })}>
                <PhoneIcon name="user-plus" />
                <span className="ph-grow">Adicionar {typedEmail}</span>
              </button>
            </li>
          ) : null}
          {emptyNote ? (
            <li className="ph-note" role="status">
              {emptyNote}
            </li>
          ) : null}
        </ul>
      ) : (
        <ul>
          {listed.map((person, index) => {
            const tag = tagOf(person);
            return (
              <li key={`${person.email ?? person.name}-${index}`} className="ph-op person" data-el={person.added ? "pessoa-adicionada" : "participante"}>
                <PhoneFace person={person} />
                <span className="ph-grow">
                  {person.name}
                  {person.email ? <small className="ph-mail">{person.email}</small> : null}
                  {person.receivedAt ? <small>{receivedLabel(person.receivedAt)}</small> : null}
                </span>
                {tag ? <span className="ph-tag">{tag}</span> : null}
                {canManage && (person.added || person.invited) ? (
                  <button type="button" className="ph-hit" aria-label={`Tirar ${person.name} da lista`} data-el="tirar-pessoa" disabled={busy} onClick={() => void remove(person)}>
                    <PhoneIcon name="x" size={18} />
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </PhoneSheet>
  );
}
