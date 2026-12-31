import Link from "next/link";
import { isAdmin } from "@/lib/admin";
import { getPool } from "@/lib/db";
import { type FolderForViewer, listFolderMembers } from "@/lib/folders";
import { GLOSSARY_LIMITS, listTeamGlossary } from "@/lib/glossary";
import { initialsOf } from "@/lib/identity";
import { listMeetingMatchesForViewer } from "@/lib/meetings";
import { opensOnlyWithKey } from "@/lib/phone-row";
import { phoneRowsOf } from "@/lib/phone-rows";
import { rememberFolderVisit } from "@/lib/recent-folders";
import { TEAM_TAB_LABELS, TEAM_TABS, type TeamTab, teamTabHref } from "@/lib/team-tabs";
import type { User } from "@/lib/users";
import { FolderMembers } from "../../FolderMembers";
import { TeamGlossary } from "../../TeamGlossary";
import { KeyLine } from "../KeyLine";
import { OfflineLine } from "../OfflineLine";
import { PhoneMeetings } from "../PhoneMeetings";
import { PlaceTop } from "./PlaceTop";

export async function PhoneTeam({ user, team, tab }: { user: User; team: FolderForViewer; tab: TeamTab }) {
  const pool = getPool();
  const viewer = { id: user.id, email: user.email, name: user.name };
  const viewerIsAdmin = isAdmin(user.email);
  const [members, listed, glossary] = await Promise.all([
    listFolderMembers(pool, team.id),
    tab === "meetings" ? listMeetingMatchesForViewer(pool, viewer, { kind: "folder", folderId: team.id }) : null,
    listTeamGlossary(pool, team.id, viewer),
    rememberFolderVisit(pool, user.id, team.id),
  ]);
  const rows = listed ? await phoneRowsOf(pool, listed, viewer, new Date()) : [];
  const counts: Record<TeamTab, number> = { meetings: team.meetingCount, glossary: glossary.length, people: members.length };
  return (
    <main className="ph-page ph-push place" data-el="time">
      <PlaceTop kind="team" id={team.id} name={team.name} canChange={viewerIsAdmin} />
      <div className="ph-head">
        <h1 data-el="nome-time">{team.name}</h1>
        <p data-el="quem-ve-o-time">{team.isPublic ? "Time público: toda a empresa lê as reuniões" : "Time privado: só quem está nele vê as reuniões"}</p>
      </div>
      <nav className="ph-tabs" aria-label="Partes do time" data-el="abas-do-time">
        {TEAM_TABS.map((id) => (
          <Link key={id} href={teamTabHref(team.id, id)} replace scroll={false} className={id === tab ? "on" : undefined} aria-current={id === tab ? "page" : undefined} data-el={`aba-${id}`}>
            <span>
              {TEAM_TAB_LABELS[id]}
              <i className="ph-num">{counts[id]}</i>
            </span>
          </Link>
        ))}
      </nav>
      <OfflineLine />
      {tab === "meetings" ? (
        <>
          <PhoneMeetings
            rows={rows}
            viewer={{ name: user.name, email: user.email }}
            place="list"
            empty={
              <div className="ph-empty near" data-el="time-vazio">
                <h2>Nenhuma reunião neste time</h2>
                <p>Quando alguém compartilhar uma reunião com {team.name}, ela aparece aqui para todo o time.</p>
              </div>
            }
          />
          <KeyLine needsKey={rows.some(opensOnlyWithKey)} />
        </>
      ) : null}
      {tab === "glossary" ? <TeamGlossary folderId={team.id} initial={glossary} canEdit={team.isMember || viewerIsAdmin} termChars={GLOSSARY_LIMITS.termChars} noteChars={GLOSSARY_LIMITS.noteChars} /> : null}
      {tab === "people" ? (
        <FolderMembers
          folderId={team.id}
          members={members.map((member) => ({ ...member, initials: initialsOf(member.name) }))}
          viewerId={user.id}
          viewerIsMember={team.isMember}
          viewerIsAdmin={viewerIsAdmin}
          isPublic={team.isPublic}
        />
      ) : null}
    </main>
  );
}
