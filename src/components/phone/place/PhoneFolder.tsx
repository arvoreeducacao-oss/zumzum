import { getPool } from "@/lib/db";
import { countLabel } from "@/lib/format";
import { listMeetingMatchesForViewer } from "@/lib/meetings";
import type { PersonalFolder } from "@/lib/personal-folders";
import { opensOnlyWithKey } from "@/lib/phone-row";
import { phoneRowsOf } from "@/lib/phone-rows";
import type { User } from "@/lib/users";
import { KeyLine } from "../KeyLine";
import { OfflineLine } from "../OfflineLine";
import { PhoneMeetings } from "../PhoneMeetings";
import { PlaceTop } from "./PlaceTop";

export async function PhoneFolder({ user, folder }: { user: User; folder: PersonalFolder }) {
  const pool = getPool();
  const viewer = { id: user.id, email: user.email, name: user.name };
  const listed = await listMeetingMatchesForViewer(pool, viewer, { kind: "personal-folder", folderId: folder.id }, "", 500);
  const rows = await phoneRowsOf(pool, listed, viewer, new Date());
  return (
    <main className="ph-page ph-push place" data-el="pasta">
      <PlaceTop kind="folder" id={folder.id} name={folder.name} canChange />
      <div className="ph-head">
        <h1 data-el="nome-pasta">{folder.name}</h1>
        <p className="ph-num" data-el="quem-ve-a-pasta">
          {folder.meetingCount > 0 ? `${countLabel(folder.meetingCount, "reunião", "reuniões")} · Só você vê` : "Só você vê"}
        </p>
      </div>
      <OfflineLine />
      <PhoneMeetings
        rows={rows}
        viewer={{ name: user.name, email: user.email }}
        place="list"
        empty={
          <div className="ph-empty near" data-el="pasta-vazia">
            <h2>Pasta vazia</h2>
            <p>Abra uma reunião e toque em Guardar em pasta.</p>
          </div>
        }
      />
      <KeyLine needsKey={rows.some(opensOnlyWithKey)} />
    </main>
  );
}
