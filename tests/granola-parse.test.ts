import { describe, expect, it } from "vitest";
import {
  parseAccount,
  parseFolders,
  parseMeetingPage,
  parseNotes,
  parseOwnTemplates,
  parseTranscriptLines,
  parseTranscriptPage,
  summaryToNotes,
} from "@/lib/granola/parse";
import { copyEstimate, fullDate, granolaHomeNotice, granolaPlanWarning, granolaRange } from "@/lib/granola/labels";

const MEETING_PAGE = `<requested_range time_range="custom">ignored</requested_range>
<meetings_data connected_user_email="lia.moreira@exemplo.com" count="2">
<meeting id="aaaa1111-0000-4000-8000-000000000001" title="Planejamento &amp; metas" date="Nov 3, 2026" meeting_at="2026-11-03T18:03:33.776-03:00" captured_by_me="true">
    <known_participants>
    Lia Moreira (note creator) (lia.moreira@exemplo.com)
    </known_participants>
    <folders>
    <folder id="folder-ciclo" title="Ciclo 2026" />
    <folder id="folder-discovery" title="Discovery" />
    </folders>
  </meeting>

<meeting id="aaaa1111-0000-4000-8000-000000000002" title="Conversa solta" meeting_at="2026-11-02T10:00:00.000-03:00" captured_by_me="true">
  </meeting>
</meetings_data>

<pagination has_more="true" total_count="3" remaining_count="1" next_cursor="cursor-2" />`;

describe("Granola meeting list", () => {
  it("reads meetings, their folders and the next cursor", () => {
    const page = parseMeetingPage(MEETING_PAGE);
    expect(page.nextCursor).toBe("cursor-2");
    expect(page.meetings).toEqual([
      {
        id: "aaaa1111-0000-4000-8000-000000000001",
        title: "Planejamento & metas",
        meetingAt: "2026-11-03T18:03:33.776-03:00",
        folders: [
          { id: "folder-ciclo", title: "Ciclo 2026" },
          { id: "folder-discovery", title: "Discovery" },
        ],
      },
      { id: "aaaa1111-0000-4000-8000-000000000002", title: "Conversa solta", meetingAt: "2026-11-02T10:00:00.000-03:00", folders: [] },
    ]);
  });

  it("stops paging when there is no next page", () => {
    expect(parseMeetingPage('<meetings_data count="0"></meetings_data><pagination has_more="false" total_count="0" />').nextCursor).toBeNull();
  });
});

describe("Granola notes", () => {
  it("reads the summary and the private notes, unescaping the text", () => {
    const [note] = parseNotes(`<meetings_data count="1">
<meeting id="note-1" title="Revisão" meeting_at="2026-10-01T09:00:00.000-03:00" created_at="2026-10-01T09:00:00.000-03:00">
  <folders>
  <folder id="folder-ciclo" title="Ciclo 2026" visibility="private" />
  </folders>
  <private_notes>Lembrar do prazo &gt; sexta</private_notes>
  <transcript available="true">instructions for the reader</transcript>
  <summary>
# Decisões

- Language Arts &gt; Writing
</summary>
</meeting>
</meetings_data>`);
    expect(note).toEqual({
      id: "note-1",
      title: "Revisão",
      meetingAt: "2026-10-01T09:00:00.000-03:00",
      privateNotes: "Lembrar do prazo > sexta",
      summary: "# Decisões\n\n- Language Arts > Writing",
      folders: [{ id: "folder-ciclo", title: "Ciclo 2026" }],
    });
  });

  it("leaves private notes empty when Granola says they are empty", () => {
    const [note] = parseNotes('<meeting id="note-2" title="X"><private_notes status="empty" /><summary>- item</summary></meeting>');
    expect(note?.privateNotes).toBe("");
  });
});

describe("Granola folders, templates and account", () => {
  it("reads folders with their parent and the next offset", () => {
    const parsed = parseFolders(
      JSON.stringify({
        truncated: true,
        next_offset: 100,
        folders: [
          { id: "folder-produto", title: "Produto", parent_folder_id: null },
          { id: "folder-discovery", title: "Discovery", parent_folder_id: "folder-produto" },
        ],
      }),
    );
    expect(parsed).toEqual({
      nextOffset: 100,
      folders: [
        { id: "folder-produto", title: "Produto", parentId: null },
        { id: "folder-discovery", title: "Discovery", parentId: "folder-produto" },
      ],
    });
  });

  it("keeps only the templates the person created", () => {
    const templates = parseOwnTemplates(
      JSON.stringify({
        templates: [
          { id: "t1", title: "1 to 1", description: "built in", source: "granola", sections: ["Top of mind"] },
          { id: "t2", title: " Checkpoint ", description: "Acompanhar o time.", source: "yours", sections: ["Feito", " Travado ", ""] },
          { id: "t3", title: "Sem seções", description: "", source: "yours", sections: [] },
        ],
      }),
    );
    expect(templates).toEqual([{ title: "Checkpoint", description: "Acompanhar o time.", sections: ["Feito", "Travado"] }]);
  });

  it("reads the account email and plan", () => {
    expect(parseAccount(JSON.stringify({ email: "Lia@Exemplo.com", mcp_plan: "free" }))).toEqual({ email: "lia@exemplo.com", plan: "free" });
  });
});

describe("Granola transcript", () => {
  it("reads a page and the offset of the next one", () => {
    const page = parseTranscriptPage(
      JSON.stringify({
        meetings: [{ transcript: "[0:01] Microphone: Oi", truncated: true, next_offset: 22, recording_context: { recorder: { name: "Lia Moreira" } } }],
      }),
    );
    expect(page).toEqual({ text: "[0:01] Microphone: Oi", recorder: "Lia Moreira", nextOffset: 22 });
  });

  it("turns desktop blocks into lines with speaker, source and offset", () => {
    const lines = parseTranscriptLines(
      "[0:05] System audio (Caio Tavares): Bom dia\n\n[0:09] Microphone: Bom dia, Caio\ncontinua aqui\n\n[1:02:03] System audio: Alguém na sala",
      "Lia Moreira",
    );
    expect(lines).toEqual([
      { offsetSeconds: 5, speaker: "Caio Tavares", source: "tab", text: "Bom dia" },
      { offsetSeconds: 9, speaker: "Lia Moreira", source: "mic", text: "Bom dia, Caio continua aqui" },
      { offsetSeconds: 3723, speaker: "", source: "tab", text: "Alguém na sala" },
    ]);
  });

  it("names phone recordings by the speaker letter", () => {
    expect(parseTranscriptLines("Speaker A: Primeira fala\nSpeaker B: Segunda fala\nSpeaker A:", "Lia Moreira")).toEqual([
      { offsetSeconds: null, speaker: "Pessoa A", source: "mic", text: "Primeira fala" },
      { offsetSeconds: null, speaker: "Pessoa B", source: "mic", text: "Segunda fala" },
    ]);
  });
});

describe("Granola summary as ZumZum notes", () => {
  it("turns headings into sections and bullets into items", () => {
    const notes = summaryToNotes("# Contexto\n\nReunião de **ciclo**.\n\n---\n\n# Decisões\n\n- Fica o filtro\n  - E o \\~prazo\n1. Sexta");
    expect(notes).toEqual({
      summary: "",
      templateName: "Granola",
      model: "granola",
      sections: [
        { title: "Contexto", items: [{ text: "Reunião de ciclo.", mine: false }] },
        {
          title: "Decisões",
          items: [
            { text: "Fica o filtro", mine: false },
            { text: "E o ~prazo", mine: false },
            { text: "Sexta", mine: false },
          ],
        },
      ],
    });
  });

  it("puts text without a heading in a Resumo section", () => {
    expect(summaryToNotes("- Um ponto")?.sections).toEqual([{ title: "Resumo", items: [{ text: "Um ponto", mine: false }] }]);
  });

  it("splits long items at sentence ends and overflows full sections", () => {
    const sentence = `${"palavra ".repeat(60).trim()}.`;
    const notes = summaryToNotes(`# Longo\n\n- ${sentence} ${sentence}\n${Array.from({ length: 45 }, (_, index) => `- item ${index}`).join("\n")}`);
    const sections = notes?.sections ?? [];
    expect(sections.every((section) => section.items.length <= 40)).toBe(true);
    expect(sections.flatMap((section) => section.items).every((item) => item.text.length <= 700)).toBe(true);
    expect(sections.map((section) => section.title)).toEqual(["Longo", "Longo"]);
    expect(sections.flatMap((section) => section.items)).toHaveLength(47);
  });

  it("returns nothing for an empty summary", () => {
    expect(summaryToNotes("  \n---\n")).toBeNull();
  });
});

describe("Granola labels", () => {
  it("shows the history range by month, or by day on the free plan", () => {
    expect(granolaRange("2023-03-14T15:00:00Z", "2026-10-30T15:00:00Z", false)).toBe("de mar/2023 a out/2026");
    expect(granolaRange("2026-10-04T15:00:00Z", "2026-11-03T15:00:00Z", true)).toBe("de 04/10 a 03/11/2026");
    expect(granolaRange("2026-10-04T15:00:00Z", "2026-10-20T15:00:00Z", false)).toBe("em out/2026");
    expect(granolaRange(null, null, false)).toBe("");
  });

  it("warns about the plan only when something will not come", () => {
    expect(granolaPlanWarning(true, false)).toBe("No plano grátis, o Granola só mostra os últimos 30 dias e não entrega a transcrição.");
    expect(granolaPlanWarning(true, true)).toBe("No plano grátis, o Granola só mostra os últimos 30 dias.");
    expect(granolaPlanWarning(false, false)).toBe("Esta conta do Granola não entrega a transcrição. Vêm o resumo e as anotações.");
    expect(granolaPlanWarning(false, true)).toBeNull();
  });

  it("uses the São Paulo day for dates near midnight", () => {
    expect(fullDate("2026-11-04T01:30:00Z")).toBe("03/11/2026");
  });

  it("estimates the copy time from the number of meetings", () => {
    expect(copyEstimate(40)).toBe("menos de um minuto");
    expect(copyEstimate(100)).toBe("cerca de um minuto");
    expect(copyEstimate(268)).toBe("uns 3 minutos");
  });

  it("keeps the home notice while a copy is stopped by an error, not by the person", () => {
    const stopped = { state: "stopped" as const, error: "unavailable", total: 266, copied: 0, connected: true };
    expect(granolaHomeNotice(null)).toEqual({ kind: "invite" });
    expect(granolaHomeNotice(stopped)).toEqual({ kind: "stopped", title: "A cópia do Granola parou em 0 de 266 reuniões", connected: true });
    expect(granolaHomeNotice({ ...stopped, error: "revoked", copied: 120, connected: false })).toEqual({
      kind: "stopped",
      title: "A cópia do Granola parou em 120 de 266 reuniões",
      connected: false,
    });
    expect(granolaHomeNotice({ ...stopped, error: "failed", total: 0 })).toMatchObject({ title: "A cópia do Granola parou" });
    expect(granolaHomeNotice({ ...stopped, error: "paused" })).toBeNull();
    expect(granolaHomeNotice({ ...stopped, state: "copying", error: null })).toBeNull();
    expect(granolaHomeNotice({ ...stopped, state: "previewing", error: null })).toBeNull();
    expect(granolaHomeNotice({ ...stopped, state: "done", error: null, copied: 266 })).toBeNull();
  });
});
