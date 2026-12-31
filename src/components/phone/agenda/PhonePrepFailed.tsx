import { NoteCard } from "../note/NoteCard";
import { PhoneBack } from "../note/NoteTopBar";
import { ReadAgendaAgain } from "./ReadAgendaAgain";

export function PhonePrepFailed() {
  return (
    <main className="ph-page reading ph-push" data-el="reuniao-marcada">
      <header className="ph-nav">
        <PhoneBack href="/" label="Voltar" />
      </header>
      <NoteCard title="Não consegui ler sua agenda agora" detail="O Google não respondeu. Tente de novo em um minuto." tone="bad" dataEl="agenda-falhou">
        <ReadAgendaAgain />
      </NoteCard>
    </main>
  );
}
