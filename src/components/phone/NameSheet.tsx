"use client";

import { type FormEvent, useState } from "react";
import { errorMessage } from "@/lib/client-api";
import { haptic } from "@/lib/haptics";
import { PhoneSheet } from "./PhoneSheet";

type NameSheetProps = { title: string; label: string; initial?: string; submit?: string; maxChars: number; dataEl: string; onSave: (name: string) => Promise<void>; onClose: () => void };

export function NameSheet({ title, label, initial = "", submit = "Salvar", maxChars, dataEl, onSave, onClose }: NameSheetProps) {
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = text.replace(/\s+/g, " ").trim();

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!next || saving) return;
    if (next === initial) return onClose();
    setSaving(true);
    setError(null);
    try {
      await onSave(next);
      haptic("done");
      onClose();
    } catch (caught) {
      haptic("wrong");
      setError(errorMessage(caught));
      setSaving(false);
    }
  }

  return (
    <PhoneSheet title={title} dataEl={dataEl} onClose={onClose}>
      <form className="ph-form" onSubmit={(event) => void save(event)}>
        <input
          type="text"
          data-autofocus
          data-el="campo-nome"
          aria-label={label}
          aria-invalid={error ? true : undefined}
          maxLength={maxChars}
          autoComplete="off"
          enterKeyHint="done"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        {error ? (
          <p className="ph-note bad" role="alert">
            {error}
          </p>
        ) : null}
        <div className="ph-act">
          <button type="submit" className="ph-bt w ph-grow" data-el="salvar-nome" disabled={!next || saving}>
            {saving ? "Salvando" : submit}
          </button>
        </div>
      </form>
    </PhoneSheet>
  );
}
