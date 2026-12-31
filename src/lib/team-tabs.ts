export const TEAM_TABS = ["meetings", "glossary", "people"] as const;

export type TeamTab = (typeof TEAM_TABS)[number];

export const TEAM_TAB_LABELS: Record<TeamTab, string> = { meetings: "Reuniões", glossary: "Glossário", people: "Pessoas" };

const TAB_PARAMS: Record<TeamTab, string | null> = { meetings: null, glossary: "glossario", people: "pessoas" };

export function teamTabFromParam(value: string | string[] | undefined): TeamTab {
  const param = Array.isArray(value) ? value[0] : value;
  return TEAM_TABS.find((tab) => TAB_PARAMS[tab] !== null && TAB_PARAMS[tab] === param) ?? "meetings";
}

export function teamTabHref(teamId: string, tab: TeamTab): string {
  const param = TAB_PARAMS[tab];
  return param ? `/times/${teamId}?aba=${param}` : `/times/${teamId}`;
}
