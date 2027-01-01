"use client";

import { Modal } from "./Modal";

type KeyChangedDialogProps = { safety: string; advice: string; confirmLabel: string; onConfirm: () => void; onClose: () => void };

export function KeyChangedDialog({ safety, advice, confirmLabel, onConfirm, onClose }: KeyChangedDialogProps) {
  return (
    <Modal
      title="A chave da sua conta mudou"
      description={`O ZumZum tranca a gravação com a chave da sua conta. A chave que chegou agora é diferente da que este aparelho conhecia. Confira se o código abaixo é igual ao seu código de segurança na página de um time no app do computador. ${advice}`}
      dataEl="aviso-chave-mudou"
      onClose={onClose}
      width={480}
    >
      <p className="key-safety" data-el="codigo-de-seguranca" aria-label={`Código de segurança: ${safety}`}>
        {safety}
      </p>
      <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
        <button type="button" className="btn ghost" data-el="agora-nao-chave" data-autofocus onClick={onClose}>
          Agora não
        </button>
        <button type="button" className="btn primary" data-el="gravar-com-chave-nova" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
