"use client";

import { useCallback, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import type { NoteParticipant } from "@/lib/meeting-participants";
import { usePeopleSearch } from "./use-people-search";

const SUGGESTION_LIMIT = 5;
const EMAIL_LIKE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type ParticipantCandidate = { email: string; name: string; avatarUrl: string | null };

export function participantsCaption(count: number, upcoming: boolean, live: boolean): string {
  if (live) return count === 1 ? "1 pessoa na reunião" : `${count} pessoas na reunião`;
  if (upcoming) return count === 1 ? "1 pessoa vai participar" : `${count} pessoas vão participar`;
  return count === 1 ? "1 pessoa participou" : `${count} pessoas participaram`;
}

export function useParticipants(people: NoteParticipant[], meetingId: string | undefined, managing: boolean) {
  const [given, setGiven] = useState(people);
  const [listed, setListed] = useState(people);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { term, settled, people: found } = usePeopleSearch(query, managing);

  if (given !== people) {
    setGiven(people);
    setListed(people);
  }

  const listedEmails = new Set(listed.map((person) => person.email?.toLowerCase()).filter(Boolean));
  const suggestions: ParticipantCandidate[] = found
    .filter((person) => !listedEmails.has(person.email.toLowerCase()))
    .slice(0, SUGGESTION_LIMIT)
    .map((person) => ({ email: person.email, name: person.name, avatarUrl: person.avatarUrl }));
  const typedEmail = EMAIL_LIKE.test(term) && !listedEmails.has(term.toLowerCase()) && !suggestions.some((person) => person.email.toLowerCase() === term.toLowerCase()) ? term : null;
  const alreadyListed = (EMAIL_LIKE.test(term) && listedEmails.has(term.toLowerCase())) || found.some((person) => listedEmails.has(person.email.toLowerCase()));
  const emptyNote = settled && suggestions.length === 0 && !typedEmail && !error ? (alreadyListed ? "Essa pessoa já está na lista." : "Ninguém com esse nome no ZumZum. Escreva o e-mail para adicionar.") : null;

  async function add(candidate: { email: string; name: string }) {
    if (!meetingId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ participant: NoteParticipant }>(`/api/meetings/${meetingId}/participants`, { method: "POST", body: candidate });
      setListed((current) => [...current, result.participant]);
      setQuery("");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function remove(person: NoteParticipant) {
    if (!meetingId || busy || !person.email) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/meetings/${meetingId}/participants`, { method: "DELETE", body: { email: person.email } });
      setListed((current) => current.filter((item) => !((item.added || item.invited) && item.email === person.email)));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  const search = useCallback((text: string) => {
    setQuery(text);
    setError(null);
  }, []);

  function addFirst() {
    const first = suggestions[0];
    if (first) void add({ email: first.email, name: first.name });
    else if (typedEmail) void add({ email: typedEmail, name: "" });
  }

  return { listed, query, search, busy, error, suggestions, typedEmail, emptyNote, add, addFirst, remove };
}
