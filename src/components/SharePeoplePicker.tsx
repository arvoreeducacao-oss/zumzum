"use client";

import { useId, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { initialsOf, toneOf } from "@/lib/faces";
import { Avatar } from "./Avatar";
import { CloseIcon } from "./icons";
import type { ClientPerson, ClientSharePerson } from "./meeting-types";
import { usePeopleSearch } from "./use-people-search";

const SUGGESTION_LIMIT = 6;

type Props = {
  chosen: ClientSharePerson[];
  onChange: (people: ClientSharePerson[]) => void;
  disabled?: boolean;
};

function shownName(person: ClientSharePerson): string {
  return person.name.trim() || person.email;
}

export function SharePeoplePicker({ chosen, onChange, disabled = false }: Props) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const { settled, people: found } = usePeopleSearch(query);

  const chosenEmails = new Set(chosen.map((person) => person.email.toLowerCase()));
  const suggestions = settled
    ? found.filter((person) => person.email.trim() !== "" && !chosenEmails.has(person.email.toLowerCase())).slice(0, SUGGESTION_LIMIT)
    : [];

  function pick(person: ClientPerson) {
    onChange([...chosen, { email: person.email.toLowerCase(), name: person.name, avatarUrl: person.avatarUrl }]);
    setQuery("");
  }

  function remove(email: string) {
    onChange(chosen.filter((person) => person.email !== email));
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      const first = suggestions[0];
      if (first) pick(first);
      return;
    }
    if (event.key === "Escape" && query !== "") {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      return;
    }
    const last = chosen[chosen.length - 1];
    if (event.key === "Backspace" && query === "" && last && last.canRemove !== false) remove(last.email);
  }

  return (
    <span className="share-people">
      <span className="field share-people-field" data-el="escolher-pessoas">
        {chosen.map((person) => (
          <span key={person.email} className="chip share-person" title={person.email}>
            {shownName(person)}
            {person.canRemove === false ? null : (
              <button type="button" aria-label={`Tirar ${shownName(person)}`} disabled={disabled} onClick={() => remove(person.email)}>
                <CloseIcon size={12} />
              </button>
            )}
          </span>
        ))}
        <input
          type="text"
          maxLength={254}
          placeholder={chosen.length === 0 ? "Busque pelo nome ou e-mail" : ""}
          aria-label="Busque pelo nome ou e-mail"
          aria-controls={suggestions.length > 0 ? listId : undefined}
          aria-expanded={suggestions.length > 0}
          role="combobox"
          aria-autocomplete="list"
          value={query}
          disabled={disabled}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
      </span>
      {suggestions.length > 0 ? (
        <span className="share-people-pop" id={listId} role="listbox" aria-label="Pessoas da organização" data-el="sugestoes">
          {suggestions.map((person, index) => (
            <button
              key={person.email}
              type="button"
              role="option"
              aria-selected={index === 0}
              className={index === 0 ? "participant participant-pick first" : "participant participant-pick"}
              data-el="sugestao"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(person)}
            >
              <Avatar initials={initialsOf(person.name || person.email)} avatarUrl={person.avatarUrl} className={`av ${toneOf(person.name || person.email)}`} />
              <span className="nm">
                {person.name || person.email}
                {person.name ? <small>{person.email}</small> : null}
              </span>
            </button>
          ))}
        </span>
      ) : null}
      {settled && suggestions.length === 0 ? (
        <span className="share-people-note">
          {found.some((person) => chosenEmails.has(person.email.toLowerCase())) ? "Essa pessoa já está na lista." : "Ninguém da organização com esse nome ou e-mail."}
        </span>
      ) : null}
    </span>
  );
}
