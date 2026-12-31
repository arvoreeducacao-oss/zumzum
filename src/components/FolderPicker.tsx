"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { CheckIcon, FolderIcon, PlusIcon, SearchIcon } from "./icons";
import type { ClientPersonalFolder } from "./meeting-types";

type FolderPickerProps = {
  meetingId?: string;
  onHold?: (folderId: string, holds: boolean) => Promise<void>;
  choices: ClientPersonalFolder[];
  onChoicesChange: (update: (choices: ClientPersonalFolder[]) => ClientPersonalFolder[]) => void;
};

function plainName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function withMembership(choice: ClientPersonalFolder, holdsMeeting: boolean, countsMeeting: boolean): ClientPersonalFolder {
  if (choice.holdsMeeting === holdsMeeting) return choice;
  if (!countsMeeting) return { ...choice, holdsMeeting };
  return { ...choice, holdsMeeting, meetingCount: Math.max(0, choice.meetingCount + (holdsMeeting ? 1 : -1)) };
}

type FolderChoicesProps = FolderPickerProps & { autoFocus?: boolean };

export function FolderChoices({ meetingId, onHold, choices, onChoicesChange, autoFocus = false }: FolderChoicesProps) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const wanted = plainName(query);
  const shown = wanted ? choices.filter((choice) => plainName(choice.name).includes(wanted)) : choices;
  const canCreate = wanted.length > 0 && !choices.some((choice) => plainName(choice.name) === wanted);

  async function toggle(choice: ClientPersonalFolder) {
    const holdsMeeting = !choice.holdsMeeting;
    setError(null);
    onChoicesChange((current) => current.map((item) => (item.id === choice.id ? withMembership(item, holdsMeeting, !onHold) : item)));
    try {
      if (onHold) await onHold(choice.id, holdsMeeting);
      else if (holdsMeeting) await api(`/api/personal-folders/${choice.id}/meetings`, { body: { meetingId } });
      else await api(`/api/personal-folders/${choice.id}/meetings/${meetingId}`, { method: "DELETE" });
      if (!onHold) router.refresh();
    } catch (caught) {
      onChoicesChange((current) => current.map((item) => (item.id === choice.id ? withMembership(item, !holdsMeeting, !onHold) : item)));
      setError(errorMessage(caught));
    }
  }

  async function create() {
    const name = query.replace(/\s+/g, " ").trim();
    if (!name || creating) return;
    setCreating(true);
    setError(null);
    try {
      const created = await api<{ id: string }>("/api/personal-folders", { body: { name, meetingId: onHold ? undefined : meetingId } });
      if (onHold) await onHold(created.id, true);
      onChoicesChange((current) => [{ id: created.id, name, meetingCount: onHold ? 0 : 1, holdsMeeting: true }, ...current.filter((item) => item.id !== created.id)]);
      setQuery("");
      if (!onHold) router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setCreating(false);
    }
  }

  function onSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (canCreate) void create();
    else if (shown.length === 1 && shown[0]) void toggle(shown[0]);
  }

  return (
    <>
      <label className="folder-pop-search" data-el="filtrar-pastas">
        <SearchIcon />
        <input
          autoFocus={autoFocus}
          value={query}
          maxLength={60}
          autoComplete="off"
          placeholder="Procurar ou criar pasta"
          aria-label="Procurar ou criar pasta"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
        />
      </label>
      {canCreate ? (
        <button type="button" className="folder-pop-create" data-el="criar-pela-busca" disabled={creating} onClick={() => void create()}>
          <PlusIcon />
          <span>
            Criar <b>{query.trim()}</b>
          </span>
          <kbd>Enter</kbd>
        </button>
      ) : null}
      {shown.length > 0 ? (
        <ul className="folder-pop-list">
          {shown.map((choice) => (
            <li key={choice.id}>
              <label className={choice.holdsMeeting ? "folder-pop-option on" : "folder-pop-option"} data-el={choice.holdsMeeting ? "pasta-marcada" : "pasta-desmarcada"}>
                <input type="checkbox" className="sr-only" checked={choice.holdsMeeting} onChange={() => void toggle(choice)} />
                <span className={choice.holdsMeeting ? "box on" : "box"} aria-hidden="true">
                  {choice.holdsMeeting ? <CheckIcon /> : null}
                </span>
                <FolderIcon size={14} />
                <span className="folder-pop-name">{choice.name}</span>
                <span className="n">{choice.meetingCount}</span>
              </label>
            </li>
          ))}
        </ul>
      ) : null}
      {choices.length === 0 && !canCreate ? <p className="folder-pop-note">Digite um nome para criar sua primeira pasta.</p> : null}
      {error ? (
        <p className="folder-pop-note error" role="alert">
          {error}
        </p>
      ) : null}
      <p className="folder-pop-foot">Só você vê suas pastas.</p>
    </>
  );
}

function heldLabel(held: ClientPersonalFolder[]): string {
  const [first] = held;
  if (!first) return "Pasta";
  return held.length === 1 ? first.name : `${first.name} +${held.length - 1}`;
}

export function FolderPicker({ meetingId, onHold, choices, onChoicesChange }: FolderPickerProps) {
  const popoverId = useId();
  const held = choices.filter((choice) => choice.holdsMeeting);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <span className="folder-picker" ref={anchorRef}>
      <button
        ref={buttonRef}
        type="button"
        className={["folder-chip", held.length === 0 ? "add" : "", open ? "on" : ""].filter(Boolean).join(" ")}
        data-el="pasta-da-reuniao"
        title={held.length > 1 ? held.map((folder) => folder.name).join(", ") : undefined}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        {held.length === 0 ? <PlusIcon size={14} /> : <FolderIcon size={14} />}
        <span className="folder-chip-name">{heldLabel(held)}</span>
      </button>
      {open ? (
        <div className="folder-pop" id={popoverId} role="dialog" aria-label="Pastas desta reunião" data-el="escolher-pastas">
          <FolderChoices meetingId={meetingId} onHold={onHold} choices={choices} onChoicesChange={onChoicesChange} autoFocus />
        </div>
      ) : null}
    </span>
  );
}
