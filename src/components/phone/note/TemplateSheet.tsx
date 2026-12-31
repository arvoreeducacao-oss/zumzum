"use client";

import type { ClientTemplateOption } from "../../meeting-types";
import { PhoneIcon } from "../PhoneIcon";
import { PhoneSheet } from "../PhoneSheet";

type TemplateSheetProps = { templates: ClientTemplateOption[]; current: string; onChoose: (templateId: string) => void; onClose: () => void };

export function TemplateSheet({ templates, current, onChoose, onClose }: TemplateSheetProps) {
  return (
    <PhoneSheet title="Modelo do resumo" note="Trocar escreve o resumo de novo." dataEl="folha-modelo" onClose={onClose}>
      <div role="radiogroup" aria-label="Modelo do resumo">
        {templates.map((template) => {
          const on = template.id === current;
          return (
            <button key={template.id} type="button" role="radio" aria-checked={on} className="ph-op" data-el="escolher-modelo" onClick={() => (on ? onClose() : onChoose(template.id))}>
              <PhoneIcon name="file-text" />
              <span className="ph-grow">{template.name}</span>
              <i className={on ? "ph-radio on" : "ph-radio"} aria-hidden="true">
                {on ? <PhoneIcon name="check" size={15} /> : null}
              </i>
            </button>
          );
        })}
      </div>
    </PhoneSheet>
  );
}
