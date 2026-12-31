import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/EmptyState";
import { ChevronRightIcon, GlobeIcon, LockIcon, PeopleIcon } from "@/components/icons";
import { NewTeamButton } from "@/components/NewTeamButton";
import { PhoneTeams } from "@/components/phone/account/PhoneTeams";
import { isAdmin } from "@/lib/admin";
import { getPool } from "@/lib/db";
import { listTeamsForAdmin } from "@/lib/folders";
import { requireCurrentUser, usesPhoneLayout } from "@/lib/session";
import { teamTabHref } from "@/lib/team-tabs";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Times" };

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export default async function TeamsPage() {
  const user = await requireCurrentUser();
  if (!isAdmin(user.email)) notFound();
  if (await usesPhoneLayout()) return <PhoneTeams user={user} />;
  const teams = await listTeamsForAdmin(getPool(), user);
  return (
    <main className="main">
      <div className="top">
        <span className="crumb" data-el="caminho">
          Administração / <b>Times</b>
        </span>
        <span className="sp" />
        <NewTeamButton />
      </div>
      <div className="body" style={{ paddingBottom: 40 }}>
        <div className="col">
          <h1 data-el="titulo">Times</h1>
          <p className="page-intro" data-el="subtitulo">
            Abra um time para mudar quem está nele, o nome ou quem lê as reuniões.
          </p>
          {teams.length === 0 ? (
            <EmptyState icon={<PeopleIcon />} title="Nenhum time ainda" el="times-vazio">
              Crie o primeiro time em Novo time para as pessoas compartilharem reuniões.
            </EmptyState>
          ) : (
            <div className="team-list" data-el="lista-de-times">
              {teams.map((team) => (
                <Link key={team.id} href={teamTabHref(team.id, "people")} className="team-row" data-el="abrir-time">
                  <span className="team-row-icon">
                    <PeopleIcon />
                  </span>
                  <span className="team-row-name">{team.name}</span>
                  <span className="team-row-readers">
                    {team.isPublic ? <GlobeIcon size={14} /> : <LockIcon size={14} />}
                    {team.isPublic ? "Toda a empresa" : "Só quem está no time"}
                  </span>
                  <span className="team-row-counts">
                    {countLabel(team.members.length, "pessoa", "pessoas")} · {countLabel(team.meetingCount, "reunião", "reuniões")}
                  </span>
                  <ChevronRightIcon size={14} />
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
