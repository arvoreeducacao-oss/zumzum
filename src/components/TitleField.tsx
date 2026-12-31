"use client";

import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState } from "react";
import { api } from "@/lib/client-api";

export function TitleField({ meetingId, initialTitle, editable }: { meetingId: string; initialTitle: string; editable: boolean }) {
  const router = useRouter();
  const [title, setTitle] = useState(initialTitle);
  const [saved, setSaved] = useState(initialTitle);
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const fit = () => {
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight}px`;
    };
    fit();
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      fit();
    });
    observer.observe(element);
    void document.fonts?.ready.then(fit);
    return () => observer.disconnect();
  }, [title]);

  if (!editable) return <h1 data-el="titulo">{initialTitle || "Sem título"}</h1>;

  async function commit() {
    const next = title.trim();
    if (!next) {
      setTitle(saved);
      return;
    }
    if (next === saved) return;
    try {
      await api(`/api/meetings/${meetingId}`, { method: "PATCH", body: { title: next } });
      setSaved(next);
      router.refresh();
    } catch {
      setTitle(saved);
    }
  }

  return (
    <textarea
      ref={ref}
      className="title-input"
      data-el="titulo"
      aria-label="Título da reunião"
      rows={1}
      value={title}
      maxLength={200}
      onChange={(event) => setTitle(event.target.value.replace(/\n/g, " "))}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
    />
  );
}
