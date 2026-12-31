"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { initialsOf, toneOf } from "@/lib/faces";
import { clockTime } from "@/lib/format";
import type { NoteParticipant } from "@/lib/meeting-participants";
import { Avatar } from "./Avatar";
import { PeopleRow } from "./GroupFace";
import { ChevronDownIcon, CloseIcon, PlusIcon } from "./icons";
import { participantsCaption, useParticipants } from "./use-participants";

export function receivedLabel(iso: string): string {
  return `recebeu a transcrição às ${clockTime(iso)}`;
}

type Props = { people: NoteParticipant[]; meetingId?: string; canManage?: boolean; upcoming?: boolean; live?: boolean };

export function MeetingParticipants({ people, meetingId, canManage = false, upcoming = false, live = false }: Props) {
  const listId = useId();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const queryRef = useRef("");
  const [open, setOpen] = useState(false);
  const managing = canManage && Boolean(meetingId);
  const { listed, query, search, busy, error, suggestions, typedEmail, emptyNote, add, addFirst, remove } = useParticipants(people, meetingId, managing);

  useEffect(() => {
    queryRef.current = query;
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (queryRef.current) {
        search("");
        return;
      }
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, search]);

  if (listed.length === 0) return null;
  const caption = participantsCaption(listed.length, upcoming, live);
  const heading = live ? "Quem está na reunião" : upcoming ? "Quem vai participar" : "Quem participou";

  function onSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    addFirst();
  }

  return (
    <span className="participants" ref={anchorRef}>
      <button
        ref={buttonRef}
        type="button"
        className={open ? "participants-pill on" : "participants-pill"}
        data-el="participantes"
        aria-label={`${heading}: ${caption}`}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        <PeopleRow people={listed} />
        <ChevronDownIcon />
      </button>
      {open ? (
        <div className="row-menu participants-pop" id={listId} role="dialog" aria-label={heading} data-el="lista-participantes">
          <p className="participants-cap">{caption}</p>
          {listed.map((person, index) => (
            <div key={`${person.email ?? person.name}-${index}`} className="participant" data-el={person.added ? "pessoa-adicionada" : "participante"}>
              <Avatar initials={person.initials} avatarUrl={person.photoUrl} className={person.isViewer ? "av me" : `av ${toneOf(person.name)}`} />
              <span className="nm">
                {person.name}
                {person.email ? <small>{person.email}</small> : null}
                {person.receivedAt ? <small>{receivedLabel(person.receivedAt)}</small> : null}
              </span>
              {person.recorded ? <span className="tag">gravou</span> : null}
              {person.added ? <span className="tag">adicionada</span> : null}
              {(person.added || person.invited) && managing ? (
                <button type="button" className="icon-btn participant-remove" data-el="tirar-pessoa" aria-label={`Tirar ${person.name} da lista`} disabled={busy} onClick={() => void remove(person)}>
                  <CloseIcon />
                </button>
              ) : null}
            </div>
          ))}
          {managing ? (
            <>
              <div className="participants-sep" />
              <label className="folder-pop-search participants-add" data-el="adicionar-pessoa">
                <PlusIcon />
                <input
                  type="text"
                  maxLength={254}
                  placeholder="Adicionar pessoa pelo nome ou e-mail"
                  aria-label="Adicionar pessoa pelo nome ou e-mail"
                  value={query}
                  disabled={busy}
                  onChange={(event) => search(event.target.value)}
                  onKeyDown={onSearchKeyDown}
                />
              </label>
              {suggestions.map((person) => (
                <button key={person.email} type="button" className="participant participant-pick" data-el="sugestao-pessoa" disabled={busy} onClick={() => void add({ email: person.email, name: person.name })}>
                  <Avatar initials={initialsOf(person.name)} avatarUrl={person.avatarUrl} className={`av ${toneOf(person.name)}`} />
                  <span className="nm">
                    {person.name}
                    <small>{person.email}</small>
                  </span>
                </button>
              ))}
              {typedEmail ? (
                <button type="button" className="participant participant-pick" data-el="adicionar-email" disabled={busy} onClick={() => void add({ email: typedEmail, name: "" })}>
                  <span className="participant-plus" aria-hidden="true">
                    <PlusIcon />
                  </span>
                  <span className="nm">
                    Adicionar {typedEmail}
                  </span>
                </button>
              ) : null}
              {emptyNote ? <p className="folder-pop-note">{emptyNote}</p> : null}
              {error ? (
                <p className="folder-pop-note error" role="alert">
                  {error}
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}
