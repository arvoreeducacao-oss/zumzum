export const SETTINGS_ITEM_SLUGS = ["voce", "gravacao", "aviso", "compartilhar", "agenda", "extensao", "app", "browsers", "celular", "assistente", "chave-de-ia", "granola", "uso"] as const;

export type SettingsItemSlug = (typeof SETTINGS_ITEM_SLUGS)[number];

export type SettingsGroup = "account" | "meetings" | "connections" | "admin";

export type SettingsItem = {
  slug: SettingsItemSlug;
  label: string;
  group: SettingsGroup;
  description: string;
};

export const SETTINGS_ITEMS: readonly SettingsItem[] = [
  {
    slug: "voce",
    label: "Você",
    group: "account",
    description: "Sua conta e como as pessoas te chamam.",
  },
  {
    slug: "gravacao",
    label: "Gravação",
    group: "meetings",
    description: "Como o ZumZum grava e transcreve suas reuniões.",
  },
  {
    slug: "aviso",
    label: "Aviso às pessoas",
    group: "meetings",
    description: "Avisar quem está na chamada é de quem grava. O ZumZum só ajuda.",
  },
  {
    slug: "compartilhar",
    label: "Compartilhar",
    group: "meetings",
    description: "Quem vê suas gravações quando elas terminam.",
  },
  {
    slug: "agenda",
    label: "Agenda",
    group: "connections",
    description: "O ZumZum só lê seus eventos, e ninguém mais vê a sua agenda.",
  },
  {
    slug: "extensao",
    label: "Extensão do navegador",
    group: "connections",
    description: "Vê no Meet quem está falando e põe o nome certo em cada fala. Durante a gravação, lê a legenda do Meet sem mostrar a legenda na chamada. Não grava áudio. Chrome e Firefox.",
  },
  {
    slug: "app",
    label: "App no computador",
    group: "connections",
    description: "Grava o microfone e o som do sistema em qualquer reunião. Mac, Windows e Linux.",
  },
  {
    slug: "browsers",
    label: "Navegadores",
    group: "connections",
    description: "Navegadores que abrem as suas reuniões cifradas. Desligue o que você não usa mais.",
  },
  {
    slug: "celular",
    label: "Celular",
    group: "connections",
    description: "Grave com a tela bloqueada pelo gravador do celular e mande o áudio para o ZumZum.",
  },
  {
    slug: "assistente",
    label: "Assistente de IA",
    group: "connections",
    description: "Liga o Claude ou outro assistente ao ZumZum para consultar suas reuniões. Ele só lê, e só o que você enxerga aqui.",
  },
  {
    slug: "chave-de-ia",
    label: "Chave de IA",
    group: "connections",
    description: "O modelo que escreve suas notas e responde suas perguntas.",
  },
  {
    slug: "granola",
    label: "Granola",
    group: "connections",
    description: "Traga suas reuniões antigas para o ZumZum.",
  },
  {
    slug: "uso",
    label: "Uso e custo",
    group: "admin",
    description: "Quanto o ZumZum gasta com IA, quantas reuniões grava e quem usa.",
  },
];

export const DEFAULT_SETTINGS_ITEM: SettingsItemSlug = "gravacao";

const LEGACY_SEGMENTS: Record<string, SettingsItemSlug> = {
  conexoes: "agenda",
};

export const LEGACY_SETTINGS_ANCHORS: Record<string, Record<string, SettingsItemSlug>> = {
  "": { captura: "gravacao", apelidos: "voce" },
  conexoes: {
    extensao: "extensao",
    app: "app",
    agenda: "agenda",
    assistente: "assistente",
    granola: "granola",
  },
};

export type SettingsLocation = {
  item: SettingsItemSlug;
  explicit: boolean;
  legacySegment: string | null;
};

export function isSettingsItem(value: string): value is SettingsItemSlug {
  return (SETTINGS_ITEM_SLUGS as readonly string[]).includes(value);
}

export function settingsItem(slug: SettingsItemSlug): SettingsItem {
  const item = SETTINGS_ITEMS.find((candidate) => candidate.slug === slug);
  if (!item) throw new Error(`unknown settings item ${slug}`);
  return item;
}

export function isSettingsPath(pathname: string): boolean {
  return pathname === "/configuracoes" || (pathname.startsWith("/configuracoes/") && pathname !== "/configuracoes/lixeira");
}

export function settingsHref(slug: SettingsItemSlug): string {
  return `/configuracoes/${slug}`;
}

export function locateSettings(segments: readonly string[] | undefined): SettingsLocation | null {
  if (!segments || segments.length === 0) return { item: DEFAULT_SETTINGS_ITEM, explicit: false, legacySegment: "" };
  const [segment] = segments;
  if (segments.length > 1 || segment === undefined) return null;
  if (isSettingsItem(segment)) return { item: segment, explicit: true, legacySegment: null };
  const legacy = LEGACY_SEGMENTS[segment];
  return legacy ? { item: legacy, explicit: true, legacySegment: segment } : null;
}

export function legacyAnchorTarget(legacySegment: string, hash: string): SettingsItemSlug | null {
  const anchor = hash.replace(/^#/, "");
  return LEGACY_SETTINGS_ANCHORS[legacySegment]?.[anchor] ?? null;
}
