import type { Metadata } from "next";
import { ListGate } from "@/components/BrowserGate";
import { EmptyState } from "@/components/EmptyState";
import { TrashIcon } from "@/components/icons";
import { MeetingList } from "@/components/MeetingList";
import { PhoneTrash } from "@/components/phone/account/PhoneTrash";
import { getPool } from "@/lib/db";
import { listMeetingsForViewer } from "@/lib/meetings";
import { requireCurrentUser, usesPhoneLayout } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Lixeira" };

export default async function TrashPage() {
  const user = await requireCurrentUser();
  if (await usesPhoneLayout()) return <PhoneTrash user={user} />;
  const viewer = { id: user.id, email: user.email };
  const items = await listMeetingsForViewer(getPool(), viewer, { kind: "trash" });
  return (
    <main className="main">
      <div className="body" style={{ paddingBottom: 40 }}>
        <div className="col">
          <h1 data-el="titulo">Lixeira</h1>
          {items.length === 0 ? (
            <EmptyState icon={<TrashIcon size={18} />} title="A lixeira está vazia" el="lixeira-vazia">
              Quando você exclui uma reunião, ela sai das listas e da busca e fica guardada aqui. Nada é apagado.
            </EmptyState>
          ) : (
            <>
              <p className="page-intro" data-el="intro-lixeira">
                Estas reuniões não aparecem nas listas nem na busca. Nada foi apagado: abra uma reunião para restaurar.
              </p>
              <ListGate>
                <MeetingList items={items} viewer={viewer} now={new Date()} actions={false} />
              </ListGate>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
