import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ListGate } from "@/components/BrowserGate";
import { EmptyState } from "@/components/EmptyState";
import { FolderMembers } from "@/components/FolderMembers";
import { GlobeIcon, LockIcon, PeopleIcon } from "@/components/icons";
import { MeetingList } from "@/components/MeetingList";
import { PhoneTeam } from "@/components/phone/place/PhoneTeam";
import { NewRecordingButton } from "@/components/RecorderProvider";
import { TeamAdminHeader } from "@/components/TeamAdminHeader";
import { TeamGlossary } from "@/components/TeamGlossary";
import { TeamTabs } from "@/components/TeamTabs";
import { getPool } from "@/lib/db";
import { isAdmin } from "@/lib/admin";
import { listFolderMembers, loadFolderForViewer } from "@/lib/folders";
import { GLOSSARY_LIMITS, listTeamGlossary } from "@/lib/glossary";
import { isUuid } from "@/lib/http";
import { initialsOf } from "@/lib/identity";
import { listMeetingsForViewer } from "@/lib/meetings";
import { rememberFolderVisit } from "@/lib/recent-folders";
import { requireCurrentUser, usesPhoneLayout } from "@/lib/session";
import { teamTabFromParam } from "@/lib/team-tabs";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Time" };

type TeamPageProps = { params: Promise<{ id: string }>; searchParams: Promise<{ aba?: string | string[] }> };

export default async function TeamPage({ params, searchParams }: TeamPageProps) {
  const user = await requireCurrentUser();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const tab = teamTabFromParam((await searchParams).aba);
  const pool = getPool();
  const viewer = { id: user.id, email: user.email };
  const viewerIsAdmin = isAdmin(user.email);
  const folder = await loadFolderForViewer(pool, id, user.id, viewerIsAdmin);
  if (!folder) notFound();
  if (await usesPhoneLayout()) return <PhoneTeam user={user} team={folder} tab={tab} />;
  const [members, items, glossary] = await Promise.all([
    listFolderMembers(pool, folder.id),
    listMeetingsForViewer(pool, viewer, { kind: "folder", folderId: folder.id }),
    listTeamGlossary(pool, folder.id, viewer),
    rememberFolderVisit(pool, user.id, folder.id),
  ]);
  return (
    <main className="main">
      <div className="top">
        <span className="crumb" data-el="caminho">
          Times / <b>{folder.name}</b>
        </span>
        <span className="sp" />
        <NewRecordingButton />
      </div>
      <div className="body" style={{ paddingBottom: 40 }}>
        <div className="col">
          {viewerIsAdmin ? <TeamAdminHeader folderId={folder.id} name={folder.name} /> : <h1 data-el="nome-time">{folder.name}</h1>}
          <p className="who-sees" data-el="quem-ve-o-time">
            {folder.isPublic ? <GlobeIcon size={14} /> : <LockIcon size={14} />}
            <span>{folder.isPublic ? "Time público: toda a empresa lê as reuniões" : "Time privado: só quem está nele vê as reuniões"}</span>
          </p>
          <TeamTabs teamId={folder.id} current={tab} counts={{ meetings: folder.meetingCount, glossary: glossary.length, people: members.length }} />
          {tab === "meetings" ? (
            items.length === 0 ? (
              <EmptyState icon={<PeopleIcon />} title="Nenhuma reunião neste time" el="time-vazio">
                Quando alguém compartilhar uma reunião com {folder.name}, ela aparece aqui para todo o time.
              </EmptyState>
            ) : (
              <ListGate>
                <MeetingList items={items} viewer={viewer} now={new Date()} />
              </ListGate>
            )
          ) : null}
          {tab === "glossary" ? (
            <TeamGlossary
              folderId={folder.id}
              initial={glossary}
              canEdit={folder.isMember || viewerIsAdmin}
              termChars={GLOSSARY_LIMITS.termChars}
              noteChars={GLOSSARY_LIMITS.noteChars}
            />
          ) : null}
          {tab === "people" ? (
            <FolderMembers
              folderId={folder.id}
              members={members.map((member) => ({ ...member, initials: initialsOf(member.name) }))}
              viewerId={user.id}
              viewerIsMember={folder.isMember}
              viewerIsAdmin={viewerIsAdmin}
              isPublic={folder.isPublic}
            />
          ) : null}
        </div>
      </div>
    </main>
  );
}
