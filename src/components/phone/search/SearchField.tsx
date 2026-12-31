"use client";

import { type FocusEvent, type FormEvent, useRef } from "react";
import { PhoneIcon } from "../PhoneIcon";
import { useGoBack } from "../use-back";

const QUERY_MAX_CHARS = 200;

type SearchFieldProps = { text: string; label: string; onText: (text: string) => void; onFocus: (event: FocusEvent) => void };

export function SearchField({ text, label, onText, onFocus }: SearchFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const close = useGoBack("/");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    inputRef.current?.blur();
  };
  return (
    <header className="ph-top finding">
      <h1 className="sr-only">Busca</h1>
      <form className="ph-find ph-glass" role="search" onSubmit={submit}>
        <PhoneIcon name="magnifying-glass" size={22} />
        <input
          ref={inputRef}
          type="search"
          data-el="campo-busca"
          aria-label={label}
          placeholder={label}
          maxLength={QUERY_MAX_CHARS}
          autoComplete="off"
          enterKeyHint="search"
          value={text}
          onFocus={onFocus}
          onChange={(event) => onText(event.target.value)}
        />
        {text ? (
          <button
            type="button"
            className="ph-hit"
            aria-label="Limpar"
            data-el="limpar-busca"
            onClick={() => {
              onText("");
              inputRef.current?.focus();
            }}
          >
            <PhoneIcon name="x" size={18} />
          </button>
        ) : null}
      </form>
      <button type="button" className="ph-shut" aria-label="Fechar a busca" data-el="fechar-busca" onClick={close}>
        <PhoneIcon name={text ? "caret-down" : "x"} size={20} />
      </button>
    </header>
  );
}
