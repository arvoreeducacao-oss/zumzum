"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { FolderNameDialog } from "./FolderNameDialog";
import { Modal } from "./Modal";

export function TeamAdminHeader({ folderId, name }: { folderId: string; name: string }) {
  const router = useRouter();
  const [renaming, setRenaming] = useState(false);
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function rename(nextName: string) {
    await api(`/api/folders/${folderId}`, { method: "PATCH", body: { name: nextName } });
    setRenaming(false);
    router.refresh();
  }

  async function archive() {
    setArchiving(true);
    setError(null);
    try {
      await api(`/api/folders/${folderId}`, { method: "DELETE" });
      router.push("/times");
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
      setArchiving(false);
    }
  }

  return (
    <>
      <div className="folder-head" data-el="cabecalho-time">
        <h1 data-el="nome-time">{name}</h1>
        <span className="folder-head-actions">
          <button type="button" className="btn ghost" data-el="renomear-time" onClick={() => setRenaming(true)}>
            Renomear
          </button>
          <button type="button" className="btn" data-el="arquivar-time" onClick={() => setConfirmingArchive(true)}>
            Arquivar
          </button>
        </span>
      </div>
      {renaming ? (
        <FolderNameDialog
          title="Renomear time"
          description="Todo mundo do time vê o nome novo."
          submitLabel="Salvar"
          initialName={name}
          dataEl="dialogo-renomear-time"
          onSubmit={rename}
          onClose={() => setRenaming(false)}
        />
      ) : null}
      {confirmingArchive ? (
        <Modal
          title="Arquivar este time?"
          description="As reuniões continuam com quem gravou, mas saem do time, e o time sai da barra lateral de todo mundo."
          dataEl="dialogo-arquivar-time"
          onClose={() => setConfirmingArchive(false)}
          width={440}
        >
          {error ? (
            <div className="notice r" role="alert" style={{ marginTop: 12 }}>
              <span>{error}</span>
            </div>
          ) : null}
          <div className="row" style={{ marginTop: 18, justifyContent: "flex-end" }}>
            <button type="button" className="btn ghost" data-el="cancelar" onClick={() => setConfirmingArchive(false)}>
              Cancelar
            </button>
            <button type="button" className="btn del" data-el="confirmar-arquivar-time" disabled={archiving} onClick={() => void archive()}>
              {archiving ? "Arquivando" : "Arquivar time"}
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
