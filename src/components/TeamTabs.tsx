import Link from "next/link";
import { TEAM_TAB_LABELS, TEAM_TABS, teamTabHref, type TeamTab } from "@/lib/team-tabs";

const TAB_ELEMENTS: Record<TeamTab, string> = { meetings: "aba-reunioes", glossary: "aba-glossario", people: "aba-pessoas" };

type TeamTabsProps = { teamId: string; current: TeamTab; counts: Record<TeamTab, number> };

export function TeamTabs({ teamId, current, counts }: TeamTabsProps) {
  return (
    <nav className="tabs team-tabs" aria-label="Partes do time" data-el="abas-do-time">
      {TEAM_TABS.map((tab) => {
        const on = tab === current;
        return (
          <Link key={tab} href={teamTabHref(teamId, tab)} className={on ? "tab on" : "tab"} aria-current={on ? "page" : undefined} data-el={TAB_ELEMENTS[tab]} scroll={false}>
            {TEAM_TAB_LABELS[tab]}
            <span className="n">{counts[tab]}</span>
          </Link>
        );
      })}
    </nav>
  );
}
