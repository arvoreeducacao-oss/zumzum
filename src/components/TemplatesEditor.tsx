"use client";

import { type PointerEvent as ReactPointerEvent, type TextareaHTMLAttributes, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, errorMessage } from "@/lib/client-api";
import type { TemplateSection } from "@/lib/notes/schema";
import { BackIcon, CheckIcon, ChevronDownIcon, CloseIcon, CopyIcon, GripIcon, LockIcon, PeopleIcon, PlusIcon, SearchIcon, TrashIcon } from "./icons";
import { Modal } from "./Modal";
import { MoreMenu } from "./NoteMoreMenu";
import { NoteNotice, withoutFinalPeriod } from "./NoteNotice";
import { PhoneIcon } from "./phone/PhoneIcon";
import { useEditorScreen } from "./use-editor-screen";

export type EditorTemplate = {
  id: string;
  ownerId: string | null;
  folderId: string | null;
  folderName: string | null;
  name: string;
  context: string;
  sections: TemplateSection[];
  titleKeywords: string[];
  builtin: boolean;
  isDefault: boolean;
  thermometer: boolean;
  meetingCount: number;
};

type Folder = { id: string; name: string };

type Props = {
  templates: EditorTemplate[];
  folders: Folder[];
  userId: string;
  granolaIds?: string[];
  initialId?: string | null;
};

type DraftSection = TemplateSection & { uid: number };

type Draft = {
  id: string | null;
  name: string;
  context: string;
  sections: DraftSection[];
  titleKeywords: string[];
  folderId: string;
  thermometer: boolean;
};

type TemplatePayload = {
  name: string;
  context: string;
  sections: TemplateSection[];
  titleKeywords: string[];
  folderId: string | null;
  thermometer: boolean;
};

type SaveState = "idle" | "saving" | "saved" | "failed" | "needs-name" | "needs-section";

type Session = {
  templateId: string | null;
  savedPayload: string | null;
  editable: boolean;
  wanted: TemplatePayload | null;
  failed: boolean;
  retryTimer: ReturnType<typeof setTimeout> | null;
};

type PendingFocus = { uid: number; part: "grip" | "title" };

const SAVE_DELAY_MILLISECONDS = 700;
const RETRY_DELAY_MILLISECONDS = 5000;
const MAX_SECTIONS = 12;

const SAVE_LABELS: Record<Exclude<SaveState, "idle" | "saved">, string> = {
  saving: "Salvando",
  failed: "Não consegui salvar",
  "needs-name": "Dê um nome para salvar",
  "needs-section": "Dê um título a uma seção para salvar",
};

function emptySection(uid: number): DraftSection {
  return { uid, title: "", instruction: "" };
}

function draftFrom(template: EditorTemplate | null, firstUid: number): Draft {
  if (!template) {
    return { id: null, name: "", context: "", sections: [emptySection(firstUid)], titleKeywords: [], folderId: "", thermometer: false };
  }
  return {
    id: template.id,
    name: template.name,
    context: template.context,
    sections: template.sections.map((section, index) => ({ ...section, uid: firstUid + index })),
    titleKeywords: template.titleKeywords,
    folderId: template.folderId ?? "",
    thermometer: template.thermometer,
  };
}

function payloadOf(draft: Draft): TemplatePayload {
  return {
    name: draft.name.trim(),
    context: draft.context.trim(),
    sections: draft.sections.filter((section) => section.title.trim()).map((section) => ({ title: section.title.trim(), instruction: section.instruction.trim() })),
    titleKeywords: draft.titleKeywords,
    folderId: draft.folderId || null,
    thermometer: draft.thermometer,
  };
}

function isEditable(template: EditorTemplate | null, userId: string): boolean {
  return template === null || (!template.builtin && template.ownerId === userId);
}

function sessionFor(template: EditorTemplate | null, draft: Draft, userId: string): Session {
  return {
    templateId: template?.id ?? null,
    savedPayload: template ? JSON.stringify(payloadOf(draft)) : null,
    editable: isEditable(template, userId),
    wanted: null,
    failed: false,
    retryTimer: null,
  };
}

function restingState(session: Session): SaveState {
  if (!session.editable || !session.templateId) return "idle";
  if (session.failed) return "failed";
  if (session.wanted && JSON.stringify(session.wanted) !== session.savedPayload) return "saving";
  return "saved";
}

function isRetryable(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status >= 500 || error.status === 408 || error.status === 429;
}

function draftProblem(draft: Draft, session: Session): SaveState | null {
  if (!draft.name.trim()) return session.templateId ? "needs-name" : "idle";
  if (!draft.sections.some((section) => section.title.trim())) return "needs-section";
  return null;
}

function defaultTemplate(templates: EditorTemplate[], userId: string): EditorTemplate | null {
  return templates.find((template) => template.ownerId === userId && !template.folderId && !template.builtin) ?? templates[0] ?? null;
}

function withPayload(templates: EditorTemplate[], id: string, payload: TemplatePayload, folders: Folder[], userId: string): EditorTemplate[] {
  const folderName = folders.find((folder) => folder.id === payload.folderId)?.name ?? null;
  const existing = templates.find((template) => template.id === id);
  const updated: EditorTemplate = {
    id,
    ownerId: existing?.ownerId ?? userId,
    builtin: existing?.builtin ?? false,
    isDefault: existing?.isDefault ?? false,
    meetingCount: existing?.meetingCount ?? 0,
    ...payload,
    folderName,
  };
  return existing ? templates.map((template) => (template.id === id ? updated : template)) : [...templates, updated];
}

function meetingCountLabel(count: number): string {
  if (count === 0) return "";
  return count === 1 ? "1 reunião" : `${count} reuniões`;
}

function listHint(template: EditorTemplate): string {
  if (template.builtin) return template.isDefault ? "padrão" : "";
  if (template.folderId) return template.folderName ?? "";
  return meetingCountLabel(template.meetingCount);
}

function GrowingTextarea({ value, shown, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string; shown: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [value, shown]);
  return <textarea ref={ref} rows={1} value={value} {...rest} />;
}

export function TemplatesEditor({ templates, folders, userId, granolaIds = [], initialId = null }: Props) {
  const [initial] = useState(() => (initialId ? templates.find((template) => template.id === initialId) : null) ?? defaultTemplate(templates, userId));
  const [items, setItems] = useState(templates);
  const [selectedId, setSelectedId] = useState<string | null>(initial?.id ?? null);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(initial, 0));
  const [saveState, setSaveState] = useState<SaveState>(() => (isEditable(initial, userId) && initial ? "saved" : "idle"));
  const [filter, setFilter] = useState("");
  const [keyword, setKeyword] = useState("");
  const { showing: showingEditor, show: showEditor, hide: hideEditor, onPhone } = useEditorScreen(initialId !== null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [draggingUid, setDraggingUid] = useState<number | null>(null);

  const draftRef = useRef(draft);
  const nextUidRef = useRef(draft.sections.length);
  const itemsRef = useRef(items);
  const [initialSessions] = useState(() => {
    const session = sessionFor(initial, draft, userId);
    return { session, byTemplate: new Map<string, Session>(initial ? [[initial.id, session]] : []) };
  });
  const sessionRef = useRef<Session | null>(initialSessions.session);
  const sessionsRef = useRef(initialSessions.byTemplate);
  const retryingRef = useRef<Set<Session>>(new Set());
  const mountedRef = useRef(false);
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sectionsRef = useRef<HTMLDivElement>(null);
  const pendingFocusRef = useRef<PendingFocus | null>(null);
  const flushRef = useRef<() => void>(() => {});

  const selected = items.find((template) => template.id === selectedId) ?? null;
  const editable = isEditable(selected, userId);
  const fromGranola = selected !== null && granolaIds.includes(selected.id);
  const missingInstructions = fromGranola && draft.sections.some((section) => !section.instruction.trim());
  const team = folders.find((folder) => folder.id === draft.folderId) ?? null;

  const groups = useMemo(() => {
    const term = filter.trim().toLowerCase();
    const visible = items.filter((template) => !term || template.name.toLowerCase().includes(term));
    return [
      { title: "Meus modelos", items: visible.filter((template) => !template.builtin && template.ownerId === userId && !template.folderId) },
      { title: "Do time", items: visible.filter((template) => !template.builtin && template.folderId) },
      { title: "Do ZumZum", items: visible.filter((template) => template.builtin) },
    ];
  }, [items, filter, userId]);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    sectionsRef.current?.querySelector<HTMLElement>(`[data-focus="${pending.part}-${pending.uid}"]`)?.focus();
  }, [draft]);

  function reserveUids(count: number): number {
    const first = nextUidRef.current;
    nextUidRef.current += count;
    return first;
  }

  function clearSaveTimer() {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
  }

  function cancelRetry(session: Session) {
    if (session.retryTimer) clearTimeout(session.retryTimer);
    session.retryTimer = null;
    retryingRef.current.delete(session);
  }

  function scheduleRetry(session: Session) {
    cancelRetry(session);
    retryingRef.current.add(session);
    session.retryTimer = setTimeout(() => {
      session.retryTimer = null;
      retryingRef.current.delete(session);
      if (sessionRef.current === session) void saveNow();
      else void persist(session);
    }, RETRY_DELAY_MILLISECONDS);
  }

  function persist(session: Session): Promise<void> {
    chainRef.current = chainRef.current.then(async () => {
      const payload = session.wanted;
      if (!payload || !session.editable) return;
      const serialized = JSON.stringify(payload);
      if (session.savedPayload === serialized) return;
      try {
        if (session.templateId) {
          await api(`/api/templates/${session.templateId}`, { method: "PUT", body: payload });
        } else {
          const created = await api<{ id: string }>("/api/templates", { body: payload });
          session.templateId = created.id;
          sessionsRef.current.set(created.id, session);
          if (sessionRef.current === session) {
            draftRef.current = { ...draftRef.current, id: created.id };
            setDraft(draftRef.current);
            setSelectedId(created.id);
          }
        }
      } catch (caught) {
        session.failed = true;
        if (sessionRef.current === session) setSaveState("failed");
        if (mountedRef.current && isRetryable(caught)) scheduleRetry(session);
        return;
      }
      session.savedPayload = serialized;
      session.failed = false;
      const templateId = session.templateId;
      setItems((current) => withPayload(current, templateId, payload, folders, userId));
      if (session.wanted && JSON.stringify(session.wanted) !== serialized) {
        void persist(session);
        return;
      }
      if (sessionRef.current === session && JSON.stringify(payloadOf(draftRef.current)) === serialized && !saveTimerRef.current) setSaveState("saved");
    });
    return chainRef.current;
  }

  function saveNow(): Promise<void> {
    clearSaveTimer();
    const session = sessionRef.current;
    if (!session?.editable) return chainRef.current;
    const current = draftRef.current;
    const problem = draftProblem(current, session);
    if (problem) {
      setSaveState(problem);
      return chainRef.current;
    }
    cancelRetry(session);
    const payload = payloadOf(current);
    session.wanted = payload;
    if (JSON.stringify(payload) === session.savedPayload) {
      session.failed = false;
      setSaveState("saved");
      return chainRef.current;
    }
    setSaveState("saving");
    return persist(session);
  }

  function edit(update: (current: Draft) => Draft, focus?: PendingFocus) {
    const session = sessionRef.current;
    if (!session?.editable) return;
    const next = update(draftRef.current);
    draftRef.current = next;
    if (focus) pendingFocusRef.current = focus;
    setDraft(next);
    clearSaveTimer();
    cancelRetry(session);
    setSaveState(draftProblem(next, session) ?? "saving");
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void saveNow();
    }, SAVE_DELAY_MILLISECONDS);
  }

  function choose(template: EditorTemplate | null) {
    showEditor();
    if (template !== null && template.id === selectedId) return;
    const outgoing = sessionRef.current;
    if (outgoing?.editable && outgoing.templateId && !draftProblem(draftRef.current, outgoing)) {
      const outgoingId = outgoing.templateId;
      const outgoingPayload = payloadOf(draftRef.current);
      setItems((current) => withPayload(current, outgoingId, outgoingPayload, folders, userId));
    }
    void saveNow();
    const next = draftFrom(template, reserveUids(template?.sections.length ?? 1));
    const session = (template && sessionsRef.current.get(template.id)) ?? sessionFor(template, next, userId);
    if (template) sessionsRef.current.set(template.id, session);
    sessionRef.current = session;
    draftRef.current = next;
    setDraft(next);
    setSelectedId(template?.id ?? null);
    setSaveState(restingState(session));
    setKeyword("");
    setActionError(null);
  }

  function moveSection(from: number, to: number, focus?: PendingFocus) {
    edit((current) => {
      if (to < 0 || to >= current.sections.length || from === to) return current;
      const sections = [...current.sections];
      const [moved] = sections.splice(from, 1);
      if (!moved) return current;
      sections.splice(to, 0, moved);
      return { ...current, sections };
    }, focus);
  }

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>, uid: number) {
    if (!editable || event.button !== 0) return;
    event.preventDefault();
    const pointerId = event.pointerId;
    setDraggingUid(uid);
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      const cards = [...(sectionsRef.current?.querySelectorAll<HTMLElement>("[data-section]") ?? [])];
      const from = draftRef.current.sections.findIndex((section) => section.uid === uid);
      let to = from;
      cards.forEach((card, index) => {
        const box = card.getBoundingClientRect();
        const middle = box.top + box.height / 2;
        if (index < from && move.clientY < middle) to = Math.min(to, index);
        if (index > from && move.clientY > middle) to = Math.max(to, index);
      });
      if (to !== from) moveSection(from, to);
    };
    const onEnd = (end: PointerEvent) => {
      if (end.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      setDraggingUid(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  }

  function addKeyword() {
    const word = keyword.trim().toLowerCase();
    setKeyword("");
    if (!word || draftRef.current.titleKeywords.includes(word)) return;
    edit((current) => ({ ...current, titleKeywords: [...current.titleKeywords, word] }));
  }

  async function duplicate() {
    const session = sessionRef.current;
    if (!session?.templateId) return;
    const source = payloadOf(draftRef.current);
    const payload: TemplatePayload = { ...source, name: `${source.name} (cópia)`.slice(0, 80), titleKeywords: [], folderId: null };
    setBusy(true);
    setActionError(null);
    try {
      const created = await api<{ id: string }>("/api/templates", { body: payload });
      const copy: EditorTemplate = {
        id: created.id,
        ownerId: userId,
        folderName: null,
        builtin: false,
        isDefault: false,
        meetingCount: 0,
        ...payload,
      };
      setItems((current) => [...current, copy]);
      choose(copy);
    } catch (caught) {
      setActionError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    const session = sessionRef.current;
    if (!session?.templateId) return;
    const templateId = session.templateId;
    setBusy(true);
    setActionError(null);
    clearSaveTimer();
    cancelRetry(session);
    session.editable = false;
    try {
      await chainRef.current;
      await api(`/api/templates/${templateId}`, { method: "DELETE" });
      sessionsRef.current.delete(templateId);
      const remaining = itemsRef.current.filter((template) => template.id !== templateId);
      setItems((current) => current.filter((template) => template.id !== templateId));
      setConfirmingDelete(false);
      choose(defaultTemplate(remaining, userId));
      hideEditor();
    } catch (caught) {
      session.editable = true;
      setActionError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    flushRef.current = () => {
      void saveNow();
      for (const session of [...retryingRef.current]) {
        cancelRetry(session);
        void persist(session);
      }
    };
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      flushRef.current();
    };
  }, []);

  const creating = selectedId === null;
  const statusLabel = saveState === "idle" || saveState === "saved" ? null : SAVE_LABELS[saveState];

  return (
    <div className={showingEditor ? "templates-body showing-editor" : "templates-body"}>
      <nav className="templates-list" aria-label="Modelos" data-el="lista-modelos">
        <button type="button" className={creating ? "nav templates-new on" : "nav templates-new"} data-el="novo-modelo" aria-current={creating ? "true" : undefined} onClick={() => choose(null)}>
          <PlusIcon size={16} />
          <span className="label">Novo modelo</span>
        </button>
        <label className="templates-search" data-el="buscar-modelo">
          <SearchIcon />
          <span className="sr-only">Buscar modelos</span>
          <input type="search" placeholder="Buscar modelos" value={filter} onChange={(event) => setFilter(event.target.value)} />
        </label>
        {groups.map((group) =>
          group.items.length === 0 ? null : (
            <div key={group.title}>
              <div className="cap">{group.title}</div>
              {group.items.map((template) => (
                <button
                  type="button"
                  key={template.id}
                  className={template.id === selectedId ? "nav on" : "nav"}
                  data-el={template.builtin ? "modelo-do-aveia" : template.folderId ? "modelo-do-time" : "modelo-linha"}
                  aria-current={template.id === selectedId ? "true" : undefined}
                  onClick={() => choose(template)}
                >
                  <span className="label">{template.name}</span>
                  <span className="n">{listHint(template)}</span>
                </button>
              ))}
            </div>
          ),
        )}
      </nav>

      <section className="templates-editor" aria-label={draft.name || "Novo modelo"} data-el="editor-modelo">
        <div className="templates-top">
          <button type="button" className={onPhone ? "ph-back ph-glass templates-back" : "icon-btn templates-back"} aria-label="Voltar para a lista" data-el="voltar" onClick={hideEditor}>
            {onPhone ? <PhoneIcon name="caret-left" /> : <BackIcon />}
          </button>
          <label className="sr-only" htmlFor="nome-modelo">
            Nome do modelo
          </label>
          <input
            id="nome-modelo"
            className="templates-name"
            data-el="nome-modelo"
            value={draft.name}
            placeholder="Nome do modelo"
            maxLength={80}
            readOnly={!editable}
            autoComplete="off"
            onChange={(event) => edit((current) => ({ ...current, name: event.target.value }))}
          />
          {editable ? (
            <span className={saveState === "failed" ? "templates-saved failed" : "templates-saved"} role="status" data-el="salvo">
              {saveState === "saved" ? (
                <>
                  <CheckIcon color="currentColor" />
                  Salvo
                </>
              ) : (
                statusLabel
              )}
            </span>
          ) : null}
          {draft.id ? (
            <MoreMenu>
              {(close) => (
                <>
                  <button
                    type="button"
                    className="menu-opt"
                    role="menuitem"
                    data-el="opcao-duplicar"
                    disabled={busy}
                    onClick={() => {
                      close();
                      void duplicate();
                    }}
                  >
                    <CopyIcon />
                    Duplicar
                  </button>
                  {editable ? (
                    <>
                      <div className="sep" />
                      <button
                        type="button"
                        className="menu-opt del"
                        role="menuitem"
                        data-el="opcao-excluir"
                        onClick={() => {
                          close();
                          setActionError(null);
                          setConfirmingDelete(true);
                        }}
                      >
                        <TrashIcon />
                        Excluir
                      </button>
                    </>
                  ) : null}
                </>
              )}
            </MoreMenu>
          ) : null}
        </div>

        {editable ? (
          <label className="templates-who" data-el="quem-usa">
            {team ? <PeopleIcon size={14} /> : <LockIcon size={14} />}
            <span className="sr-only">Quem usa este modelo</span>
            <select value={draft.folderId} onChange={(event) => edit((current) => ({ ...current, folderId: event.target.value }))}>
              <option value="">Só você</option>
              {draft.folderId && !team ? <option value={draft.folderId}>Time {selected?.folderName ?? ""}</option> : null}
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  Time {folder.name}
                </option>
              ))}
            </select>
            <ChevronDownIcon />
          </label>
        ) : (
          <p className="templates-locked" data-el="quem-usa">
            {selected?.builtin ? "Este modelo é do ZumZum e não muda. Duplique para ajustar do seu jeito." : "Este modelo é de outra pessoa do time. Duplique para ajustar do seu jeito."}
          </p>
        )}

        <div className="templates-rule" data-el="regra-automatica">
          Usar sozinho quando o título da reunião tiver
          {draft.titleKeywords.map((word) => (
            <span key={word} className="chip" data-el="palavra">
              {word}
              {editable ? (
                <button type="button" aria-label={`Tirar a palavra ${word}`} onClick={() => edit((current) => ({ ...current, titleKeywords: current.titleKeywords.filter((existing) => existing !== word) }))}>
                  <CloseIcon size={12} />
                </button>
              ) : null}
            </span>
          ))}
          {draft.titleKeywords.length === 0 && !editable ? <span className="chip">nenhuma palavra</span> : null}
          {editable ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                addKeyword();
              }}
            >
              <label className="sr-only" htmlFor="nova-palavra">
                Nova palavra do título
              </label>
              <input id="nova-palavra" className="templates-keyword" data-el="nova-palavra" placeholder="+ palavra" value={keyword} maxLength={40} autoComplete="off" onChange={(event) => setKeyword(event.target.value)} onBlur={addKeyword} />
            </form>
          ) : null}
        </div>

        {actionError && !confirmingDelete ? <NoteNotice tone="error" role="alert" dataEl="erro-modelo" title={withoutFinalPeriod(actionError)} /> : null}

        {missingInstructions ? <NoteNotice tone="warn" role="status" dataEl="aviso-instrucoes" title="Falta a instrução de cada seção" detail="Copie do Granola: Settings, Templates, Show Advanced Options" /> : null}

        <label className="templates-label" htmlFor="contexto-modelo">
          Contexto da reunião
        </label>
        <GrowingTextarea
          shown={showingEditor}
          id="contexto-modelo"
          className="templates-context"
          data-el="contexto"
          value={draft.context}
          readOnly={!editable}
          maxLength={4000}
          placeholder="Quem é você, que reunião é esta e o que importa guardar dela."
          onChange={(event) => edit((current) => ({ ...current, context: event.target.value }))}
        />

        <div className="templates-switch" data-el="termometro-do-modelo">
          <button
            type="button"
            role="switch"
            aria-checked={draft.thermometer}
            aria-labelledby="termometro-modelo-rotulo"
            aria-describedby="termometro-modelo-dica"
            className="switch"
            disabled={!editable}
            onClick={() => edit((current) => ({ ...current, thermometer: !current.thermometer }))}
          >
            <i />
          </button>
          <span>
            <span id="termometro-modelo-rotulo" className="templates-switch-title">
              Medir o termômetro da conversa
            </span>
            <span id="termometro-modelo-dica" className="templates-switch-hint">
              As notas dizem se a conversa está tranquila, pede atenção ou mostra risco, e separam a reclamação do que pode virar problema.
            </span>
          </span>
        </div>

        <p className="templates-label" id="secoes-modelo">
          Seções <span>· toda nota deste modelo sai com estas, nesta ordem</span>
        </p>
        <div ref={sectionsRef} className="templates-sections" role="list" aria-labelledby="secoes-modelo" data-el="secoes">
          {draft.sections.map((section, index) => {
            const missing = fromGranola && !section.instruction.trim();
            const name = section.title.trim() || `${index + 1}`;
            return (
              <div
                key={section.uid}
                role="listitem"
                className={draggingUid === section.uid ? "templates-section dragging" : "templates-section"}
                data-section
                data-el={missing ? "secao-sem-instrucao" : "secao"}
              >
                {editable ? (
                  <button
                    type="button"
                    className="templates-grip"
                    data-el="arrastar-secao"
                    data-focus={`grip-${section.uid}`}
                    aria-label={`Mudar a ordem da seção ${name}, posição ${index + 1} de ${draft.sections.length}. Use as setas para cima e para baixo`}
                    onPointerDown={(event) => startDrag(event, section.uid)}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                      event.preventDefault();
                      moveSection(index, index + (event.key === "ArrowUp" ? -1 : 1), { uid: section.uid, part: "grip" });
                    }}
                  >
                    <GripIcon />
                  </button>
                ) : (
                  <span />
                )}
                <div className="templates-section-text">
                  <input
                    aria-label={`Título da seção ${index + 1}`}
                    data-focus={`title-${section.uid}`}
                    value={section.title}
                    placeholder="Título da seção"
                    maxLength={80}
                    readOnly={!editable}
                    autoComplete="off"
                    onChange={(event) => edit((current) => ({ ...current, sections: current.sections.map((existing) => (existing.uid === section.uid ? { ...existing, title: event.target.value } : existing)) }))}
                  />
                  <GrowingTextarea
                    shown={showingEditor}
                    aria-label={`O que entra na seção ${name}`}
                    className={missing ? "missing" : undefined}
                    data-el={missing ? "instrucao-vazia" : undefined}
                    value={section.instruction}
                    placeholder={fromGranola ? "Cole a instrução" : "O que o ZumZum deve registrar aqui."}
                    maxLength={600}
                    readOnly={!editable}
                    onChange={(event) => edit((current) => ({ ...current, sections: current.sections.map((existing) => (existing.uid === section.uid ? { ...existing, instruction: event.target.value } : existing)) }))}
                  />
                </div>
                {editable && draft.sections.length > 1 ? (
                  <button
                    type="button"
                    className="icon-btn templates-remove"
                    aria-label={`Tirar a seção ${name}`}
                    data-el="tirar-secao"
                    onClick={() => edit((current) => ({ ...current, sections: current.sections.filter((existing) => existing.uid !== section.uid) }))}
                  >
                    <CloseIcon />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
        {editable && draft.sections.length < MAX_SECTIONS ? (
          <button
            type="button"
            className="btn ghost templates-add"
            data-el="nova-secao"
            onClick={() => {
              const section = emptySection(reserveUids(1));
              edit((current) => ({ ...current, sections: [...current.sections, section] }), { uid: section.uid, part: "title" });
            }}
          >
            <PlusIcon />
            Nova seção
          </button>
        ) : null}
      </section>

      {confirmingDelete ? (
        <Modal
          title="Excluir este modelo?"
          description="As notas que já saíram com ele continuam como estão. O modelo não vai para a lixeira e não dá para desfazer."
          dataEl="dialogo-excluir-modelo"
          onClose={() => setConfirmingDelete(false)}
          width={440}
        >
          {actionError ? (
            <div style={{ marginTop: 12 }}>
              <NoteNotice tone="error" role="alert" title={withoutFinalPeriod(actionError)} />
            </div>
          ) : null}
          <div className="row" style={{ marginTop: 18, justifyContent: "flex-end" }}>
            <button type="button" className="btn ghost" data-el="cancelar" onClick={() => setConfirmingDelete(false)}>
              Cancelar
            </button>
            <button type="button" className="btn del" data-el="confirmar-excluir-modelo" disabled={busy} onClick={() => void remove()}>
              {busy ? "Excluindo" : "Excluir modelo"}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
