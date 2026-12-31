import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { ListGate } from "@/components/BrowserGate";
import { EmptyState } from "@/components/EmptyState";
import { FolderIcon, LockIcon } from "@/components/icons";
import { MeetingList } from "@/components/MeetingList";
import { PersonalFolderHeader } from "@/components/PersonalFolderHeader";
import { PhoneFolder } from "@/components/phone/place/PhoneFolder";
import { NewRecordingButton } from "@/components/RecorderProvider";
import { getPool } from "@/lib/db";
import { teamFolderExists } from "@/lib/folders";
import { countLabel } from "@/lib/format";
import { isUuid } from "@/lib/http";
import { listMeetingsForViewer } from "@/lib/meetings";
import { listPersonalFolders } from "@/lib/personal-folders";
import { requireCurrentUser, usesPhoneLayout } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Pasta" };

export default async function PersonalFolderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireCurrentUser();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const pool = getPool();
  const viewer = { id: user.id, email: user.email };
  const folder = (await listPersonalFolders(pool, viewer)).find((candidate) => candidate.id === id);
  if (!folder) {
    if (await teamFolderExists(pool, id)) permanentRedirect(`/times/${id}`);
    notFound();
  }
  if (await usesPhoneLayout()) return <PhoneFolder user={user} folder={folder} />;
  const items = await listMeetingsForViewer(pool, viewer, { kind: "personal-folder", folderId: folder.id }, "", 500);
  return (
    <main className="main">
      <div className="top">
        <span className="crumb" data-el="caminho">
          Pastas / <b>{folder.name}</b>
        </span>
        <span className="sp" />
        <NewRecordingButton />
      </div>
      <div className="body" style={{ paddingBottom: 40 }}>
        <div className="col">
          <PersonalFolderHeader folderId={folder.id} name={folder.name} />
          <p className="who-sees" data-el="quem-ve-a-pasta">
            {folder.meetingCount > 0 ? (
              <>
                <span>{countLabel(folder.meetingCount, "reunião", "reuniões")}</span>
                <span aria-hidden="true">·</span>
              </>
            ) : null}
            <LockIcon size={14} />
            <span>Só você vê</span>
          </p>
          {items.length === 0 ? (
            <EmptyState icon={<FolderIcon size={20} />} title="Pasta vazia" el="pasta-vazia">
              Abra uma reunião e use <b>Pastas</b>.
            </EmptyState>
          ) : (
            <ListGate>
              <MeetingList items={items} viewer={viewer} now={new Date()} />
            </ListGate>
          )}
        </div>
      </div>
    </main>
  );
}
