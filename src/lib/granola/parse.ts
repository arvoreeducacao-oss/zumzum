import type { GeneratedNotes, GeneratedSection } from "@/lib/notes/schema";

export type GranolaFolderRef = { id: string; title: string };

export type GranolaListedMeeting = { id: string; title: string; meetingAt: string | null; folders: GranolaFolderRef[] };

export type GranolaPage = { meetings: GranolaListedMeeting[]; nextCursor: string | null };

export type GranolaFolder = { id: string; title: string; parentId: string | null };

export type GranolaNote = {
  id: string;
  title: string;
  meetingAt: string | null;
  privateNotes: string;
  summary: string;
  folders: GranolaFolderRef[];
};

export type GranolaTemplate = { title: string; description: string; sections: string[] };

export type GranolaTranscriptPage = { text: string; recorder: string | null; nextOffset: number | null };

export type ParsedLine = { offsetSeconds: number | null; speaker: string; source: "mic" | "tab"; text: string };

const SECTION_ITEM_LIMIT = 40;
const ITEM_CHAR_LIMIT = 700;
const SECTION_TITLE_LIMIT = 120;

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&amp;/g, "&");
}

function attributesOf(tag: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of tag.matchAll(/([a-z_]+)="([^"]*)"/g)) attributes[match[1] as string] = unescapeXml(match[2] as string);
  return attributes;
}

function foldersIn(block: string): GranolaFolderRef[] {
  const folders: GranolaFolderRef[] = [];
  for (const match of block.matchAll(/<folder\s[^>]*\/?>/g)) {
    const attributes = attributesOf(match[0]);
    if (attributes.id) folders.push({ id: attributes.id, title: attributes.title ?? "" });
  }
  return folders;
}

function meetingBlocks(text: string): { tag: string; body: string }[] {
  const blocks: { tag: string; body: string }[] = [];
  for (const match of text.matchAll(/<meeting\s[^>]*>([\s\S]*?)<\/meeting>/g)) {
    const tag = match[0].slice(0, match[0].indexOf(">") + 1);
    blocks.push({ tag, body: match[1] as string });
  }
  return blocks;
}

export function parseMeetingPage(text: string): GranolaPage {
  const meetings = meetingBlocks(text).flatMap(({ tag, body }) => {
    const attributes = attributesOf(tag);
    if (!attributes.id) return [];
    return [{ id: attributes.id, title: attributes.title ?? "", meetingAt: attributes.meeting_at ?? null, folders: foldersIn(body) }];
  });
  const pagination = text.match(/<pagination\s[^>]*>/);
  const paging = pagination ? attributesOf(pagination[0]) : {};
  return { meetings, nextCursor: paging.has_more === "true" && paging.next_cursor ? paging.next_cursor : null };
}

function innerOf(body: string, tag: string): string {
  const match = body.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  return match ? unescapeXml((match[1] as string).trim()) : "";
}

export function parseNotes(text: string): GranolaNote[] {
  return meetingBlocks(text).flatMap(({ tag, body }) => {
    const attributes = attributesOf(tag);
    if (!attributes.id) return [];
    return [
      {
        id: attributes.id,
        title: attributes.title ?? "",
        meetingAt: attributes.meeting_at ?? attributes.created_at ?? null,
        privateNotes: innerOf(body, "private_notes"),
        summary: innerOf(body, "summary"),
        folders: foldersIn(body),
      },
    ];
  });
}

export function parseFolders(text: string): { folders: GranolaFolder[]; nextOffset: number | null } {
  const said = JSON.parse(text) as { folders?: { id?: unknown; title?: unknown; parent_folder_id?: unknown }[]; truncated?: unknown; next_offset?: unknown };
  const folders = (said.folders ?? []).flatMap((folder) =>
    typeof folder.id === "string"
      ? [{ id: folder.id, title: typeof folder.title === "string" ? folder.title : "", parentId: typeof folder.parent_folder_id === "string" ? folder.parent_folder_id : null }]
      : [],
  );
  const nextOffset = said.truncated === true && typeof said.next_offset === "number" ? said.next_offset : null;
  return { folders, nextOffset };
}

export function parseOwnTemplates(text: string): GranolaTemplate[] {
  const said = JSON.parse(text) as { templates?: { title?: unknown; description?: unknown; source?: unknown; sections?: unknown }[] };
  return (said.templates ?? []).flatMap((template) => {
    if (template.source !== "yours" || typeof template.title !== "string" || !template.title.trim()) return [];
    const sections = Array.isArray(template.sections) ? template.sections.filter((section): section is string => typeof section === "string" && section.trim().length > 0) : [];
    if (sections.length === 0) return [];
    return [{ title: template.title.trim(), description: typeof template.description === "string" ? template.description.trim() : "", sections: sections.map((section) => section.trim()) }];
  });
}

export function parseAccount(text: string): { email: string; plan: string } {
  const said = JSON.parse(text) as { email?: unknown; mcp_plan?: unknown };
  return { email: typeof said.email === "string" ? said.email.toLowerCase() : "", plan: typeof said.mcp_plan === "string" ? said.mcp_plan : "" };
}

export function parseTranscriptPage(text: string): GranolaTranscriptPage {
  const said = JSON.parse(text) as {
    meetings?: { transcript?: unknown; next_offset?: unknown; truncated?: unknown; recording_context?: { recorder?: { name?: unknown } } }[];
    transcript?: unknown;
    next_offset?: unknown;
    truncated?: unknown;
    recording_context?: { recorder?: { name?: unknown } };
  };
  const page = said.meetings?.[0] ?? said;
  const recorder = page.recording_context?.recorder?.name;
  return {
    text: typeof page.transcript === "string" ? page.transcript : "",
    recorder: typeof recorder === "string" && recorder.trim() ? recorder.trim() : null,
    nextOffset: page.truncated === true && typeof page.next_offset === "number" ? page.next_offset : null,
  };
}

const LINE_START = /^(?:\[(?:(\d+):)?(\d+):(\d{2})\]\s*)?(Microphone|System audio(?:\s*\(([^)\n]*)\))?|Speaker\s+([A-Z0-9]{1,3})):\s?(.*)$/;

export function parseTranscriptLines(text: string, recorder: string): ParsedLine[] {
  const lines: ParsedLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    const match = line.match(LINE_START);
    if (!match) {
      const previous = lines.at(-1);
      if (previous) previous.text = `${previous.text} ${line.trim()}`.trim();
      continue;
    }
    const [, hours, minutes, seconds, label, systemName, speakerLetter, spoken] = match;
    const offsetSeconds = minutes !== undefined && seconds !== undefined ? Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds) : null;
    let speaker = "";
    let source: "mic" | "tab" = "tab";
    if (label === "Microphone") {
      speaker = recorder;
      source = "mic";
    } else if (speakerLetter) {
      speaker = `Pessoa ${speakerLetter}`;
      source = "mic";
    } else {
      speaker = systemName?.trim() ?? "";
    }
    lines.push({ offsetSeconds, speaker, source, text: (spoken ?? "").trim() });
  }
  return lines.filter((line) => line.text.length > 0);
}

function cleanMarkdown(text: string): string {
  return text
    .replace(/\\([\\`*_{}[\]()#+\-.!~|>])/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function splitLongItem(text: string): string[] {
  if (text.length <= ITEM_CHAR_LIMIT) return [text];
  const pieces: string[] = [];
  let current = "";
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if (sentence.length > ITEM_CHAR_LIMIT) {
      if (current) pieces.push(current);
      current = "";
      for (let start = 0; start < sentence.length; start += ITEM_CHAR_LIMIT) pieces.push(sentence.slice(start, start + ITEM_CHAR_LIMIT));
      continue;
    }
    if (current && current.length + 1 + sentence.length > ITEM_CHAR_LIMIT) {
      pieces.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

export function summaryToNotes(summary: string): GeneratedNotes | null {
  const sections: GeneratedSection[] = [];
  let current: GeneratedSection | null = null;
  const open = (title: string) => {
    current = { title: title.slice(0, SECTION_TITLE_LIMIT), items: [] };
    sections.push(current);
    return current;
  };
  for (const raw of summary.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) continue;
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      open(cleanMarkdown(heading[1] as string));
      continue;
    }
    const bullet = line.match(/^(?:[-*+]|\d+[.)])\s+(.+)$/);
    const text = cleanMarkdown(bullet ? (bullet[1] as string) : line);
    if (!text) continue;
    let section: GeneratedSection = current ?? open("Resumo");
    for (const piece of splitLongItem(text)) {
      if (section.items.length >= SECTION_ITEM_LIMIT) section = open(section.title);
      section.items.push({ text: piece, mine: false });
    }
  }
  const filled = sections.filter((section) => section.items.length > 0);
  if (filled.length === 0) return null;
  return { summary: "", sections: filled, templateName: "Granola", model: "granola" };
}
