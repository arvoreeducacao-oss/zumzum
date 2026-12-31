"use client";

import { useRef } from "react";
import { CloseIcon, SearchIcon } from "./icons";

export function SearchPageField({ query }: { query: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <form className="search-field" role="search" action="/" data-el="campo-busca">
      <SearchIcon size={20} />
      <label className="sr-only" htmlFor="busca-pagina">
        Buscar em notas e transcrições
      </label>
      <input ref={inputRef} key={query} id="busca-pagina" name="q" type="search" defaultValue={query} maxLength={200} autoComplete="off" />
      <button
        type="button"
        className="icon-btn"
        aria-label="Limpar a busca"
        data-el="limpar-busca"
        onClick={() => {
          if (!inputRef.current) return;
          inputRef.current.value = "";
          inputRef.current.focus();
        }}
      >
        <CloseIcon size={16} />
      </button>
    </form>
  );
}
