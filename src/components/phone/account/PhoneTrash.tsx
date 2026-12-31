import { getPool } from "@/lib/db";
import { listMeetingMatchesForViewer } from "@/lib/meetings";
import { opensOnlyWithKey } from "@/lib/phone-row";
import { phoneRowsOf } from "@/lib/phone-rows";
import type { User } from "@/lib/users";
import { KeyLine } from "../KeyLine";
import { PhoneBack } from "../note/NoteTopBar";
import { OfflineLine } from "../OfflineLine";
import { PHONE_ACCOUNT_HREF } from "../PhoneHeader";
import { PhoneMeetings } from "../PhoneMeetings";

export async function PhoneTrash({ user }: { user: User }) {
  const pool = getPool();
  const viewer = { id: user.id, email: user.email, name: user.name };
  const rows = await phoneRowsOf(pool, await listMeetingMatchesForViewer(pool, viewer, { kind: "trash" }), viewer, new Date());
  return (
    <main className="ph-page ph-push place" data-el="lixeira">
      <header className="ph-nav">
        <PhoneBack href={PHONE_ACCOUNT_HREF} label="Voltar" />
      </header>
      <div className="ph-head">
        <h1 data-el="titulo">Lixeira</h1>
        {rows.length > 0 ? <p data-el="intro-lixeira">Estas reuniões não aparecem nas listas nem na busca. Nada foi apagado: abra uma reunião para restaurar.</p> : null}
      </div>
      <OfflineLine />
      <PhoneMeetings
        rows={rows}
        viewer={{ name: user.name, email: user.email }}
        place="trash"
        empty={
          <div className="ph-empty near" data-el="lixeira-vazia">
            <h2>A lixeira está vazia</h2>
            <p>Quando você exclui uma reunião, ela sai das listas e da busca e fica guardada aqui. Nada é apagado.</p>
          </div>
        }
      />
      <KeyLine needsKey={rows.some(opensOnlyWithKey)} />
    </main>
  );
}
