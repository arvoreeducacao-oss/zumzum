"use client";

import { appRecorder, type StartProblem } from "@/lib/app-recorder";
import type { PhoneIconName } from "../icon-paths";
import { PhoneIcon } from "../PhoneIcon";
import { PhoneSheet } from "../PhoneSheet";

type Copy = { icon: PhoneIconName; title: string; detail: string };

const COPY: Record<StartProblem, Copy> = {
  "not-allowed": { icon: "microphone-slash", title: "O microfone está desligado", detail: "O app não pode usar o microfone. Libere nos ajustes do celular." },
  unsupported: { icon: "device-mobile", title: "Este celular não grava", detail: "Este celular é antigo demais para gravar. É preciso o Android 10 ou mais novo." },
  "no-key": { icon: "key", title: "Falta a sua chave", detail: "Abra o ZumZum no computador uma vez. Ele cria a chave que protege as suas gravações." },
  offline: { icon: "wifi-slash", title: "Sem internet", detail: "Sem conexão com o ZumZum. Confira a internet e tente de novo." },
  "signed-out": { icon: "lock", title: "Falta entrar", detail: "Entre com o Google da empresa para gravar no ZumZum." },
  failed: { icon: "microphone-slash", title: "A gravação não começou", detail: "Tente de novo." },
};

const MAY_RETRY: ReadonlySet<StartProblem> = new Set(["offline", "signed-out", "failed"]);

type StartProblemSheetProps = { problem: StartProblem; onRetry: () => void; onClose: () => void };

export function StartProblemSheet({ problem, onRetry, onClose }: StartProblemSheetProps) {
  const { icon, title, detail } = COPY[problem];
  const act = (run: () => void) => () => {
    onClose();
    run();
  };
  const main =
    problem === "not-allowed" ? { label: "Abrir os Ajustes", run: () => appRecorder()?.openSettings() } : MAY_RETRY.has(problem) ? { label: "Tentar de novo", run: onRetry } : null;
  return (
    <PhoneSheet title={title} dataEl="nao-comecou-a-gravar" onClose={onClose}>
      <div className="ph-trouble">
        <PhoneIcon name={icon} size={40} />
        <p>{detail}</p>
      </div>
      <div className="ph-act">
        <button type="button" className="ph-bt press ph-grow" data-el="agora-nao" onClick={onClose}>
          {main ? "Agora não" : "Fechar"}
        </button>
        {main ? (
          <button type="button" className="ph-bt w ph-grow" data-autofocus data-el="resolver-gravacao" onClick={act(main.run)}>
            {main.label}
          </button>
        ) : null}
      </div>
    </PhoneSheet>
  );
}
