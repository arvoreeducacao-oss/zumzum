"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { FolderIcon } from "./icons";
import { Modal } from "./Modal";
import { FolderNameDialog } from "./FolderNameDialog";

export function PersonalFolderHeader({ folderId, name }: { folderId: string; name: string }) {
  const router = useRouter();
  const [renaming, setRenaming] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function rename(nextName: string) {
    await api(`/api/personal-folders/${folderId}`, { method: "PATCH", body: { name: nextName } });
    setRenaming(false);
    router.refresh();
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/personal-folders/${folderId}`, { method: "DELETE" });
      router.push("/");
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  }

  return (
    <>
      <div className="folder-head" data-el="cabecalho-pasta">
        <span className="folder-head-icon">
          <FolderIcon size={20} />
        </span>
        <h1 data-el="nome-pasta">{name}</h1>
        <span className="folder-head-actions">
          <button type="button" className="btn ghost" data-el="renomear" onClick={() => setRenaming(true)}>
            Renomear
          </button>
          <button type="button" className="btn del" data-el="apagar-pasta" onClick={() => setConfirmingDelete(true)}>
            Excluir pasta
          </button>
        </span>
      </div>
      {renaming ? (
        <FolderNameDialog
          title="Renomear pasta"
          description="Só você vê suas pastas."
          submitLabel="Salvar"
          initialName={name}
          dataEl="dialogo-renomear-pasta"
          onSubmit={rename}
          onClose={() => setRenaming(false)}
        />
      ) : null}
      {confirmingDelete ? (
        <Modal
          title="Excluir esta pasta?"
          description="As reuniões continuam no Início, nos times e nas outras pastas. A pasta não vai para a lixeira e não dá para desfazer."
          dataEl="dialogo-apagar-pasta"
          onClose={() => setConfirmingDelete(false)}
          width={440}
        >
          {error ? (
            <div className="notice r" role="alert" style={{ marginTop: 12 }}>
              <span>{error}</span>
            </div>
          ) : null}
          <div className="row" style={{ marginTop: 18, justifyContent: "flex-end" }}>
            <button type="button" className="btn ghost" data-el="cancelar" onClick={() => setConfirmingDelete(false)}>
              Cancelar
            </button>
            <button type="button" className="btn del" data-el="confirmar-apagar-pasta" disabled={busy} onClick={() => void remove()}>
              {busy ? "Excluindo" : "Excluir pasta"}
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
