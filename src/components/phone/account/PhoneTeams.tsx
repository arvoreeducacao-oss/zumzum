import Link from "next/link";
import { getPool } from "@/lib/db";
import { listTeamsForAdmin } from "@/lib/folders";
import { countLabel } from "@/lib/format";
import { teamTabHref } from "@/lib/team-tabs";
import type { User } from "@/lib/users";
import { NewTeamButton } from "../../NewTeamButton";
import { PhoneIcon } from "../PhoneIcon";
import { PhonePane } from "./PhonePane";

export async function PhoneTeams({ user }: { user: User }) {
  const teams = await listTeamsForAdmin(getPool(), user);
  return (
    <PhonePane title="Times" description="Abra um time para mudar quem está nele, o nome ou quem lê as reuniões." dataEl="times">
      {teams.length === 0 ? (
        <div className="ph-empty near" data-el="times-vazio">
          <h2>Nenhum time ainda</h2>
          <p>Crie o primeiro time em Novo time para as pessoas compartilharem reuniões.</p>
        </div>
      ) : (
        <section className="ph-group-box" aria-label="Times" data-el="lista-de-times">
          {teams.map((team) => (
            <Link key={team.id} href={teamTabHref(team.id, "people")} className="ph-op" data-el="abrir-time">
              <PhoneIcon name={team.isPublic ? "users-three" : "lock"} />
              <span className="ph-grow">
                {team.name}
                <small className="ph-num">
                  {team.isPublic ? "Toda a empresa" : "Só quem está no time"} · {countLabel(team.members.length, "pessoa", "pessoas")} · {countLabel(team.meetingCount, "reunião", "reuniões")}
                </small>
              </span>
              <em>
                <PhoneIcon name="caret-right" size={14} />
              </em>
            </Link>
          ))}
        </section>
      )}
      <NewTeamButton />
    </PhonePane>
  );
}
