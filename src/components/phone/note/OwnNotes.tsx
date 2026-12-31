import { FormattedNotes } from "../../FormattedNotes";
import { PhoneIcon } from "../PhoneIcon";
import { NoteEmpty } from "./NoteSummary";

export function OwnNotes({ text }: { text: string }) {
  if (text.trim() === "") {
    return (
      <NoteEmpty title="Você não escreveu notas nesta reunião" dataEl="notas-vazias">
        O que você escrever enquanto grava aparece aqui.
      </NoteEmpty>
    );
  }
  return (
    <div className="ph-pad" data-el="suas-notas">
      <FormattedNotes text={text} />
      <p className="ph-only-you">
        <PhoneIcon name="lock" size={16} />
        Só você vê as notas
      </p>
    </div>
  );
}
