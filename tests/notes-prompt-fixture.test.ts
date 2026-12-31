import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildNotesPrompt, formatTranscriptForModel } from "@/lib/notes/prompt";
import { THERMOMETER_PROMPT_RULES } from "@/lib/notes/thermometer";

type FixtureLine = { speaker: string; text: string; atMs: number; source?: string };
type FixturePrint = { label: string; atMs: number; app?: string; window?: string };
type FixtureCase = {
  name: string;
  input: {
    title: string;
    template: { name: string; context: string; sections: { title: string; instruction: string }[]; thermometer: boolean };
    myNotes: string;
    ownerName?: string;
    glossary?: { term: string; note: string }[];
    prints?: FixturePrint[];
    transcript: FixtureLine[];
  };
  prompt: string;
};

const fixture = JSON.parse(readFileSync(new URL("./fixtures/notes-prompt.json", import.meta.url), "utf8")) as {
  startedAt: string;
  thermometerRules: string[];
  cases: FixtureCase[];
  truncation: { maxChars: number; transcript: FixtureLine[]; text: string };
};

const startedAt = new Date(fixture.startedAt);
const at = (ms: number) => new Date(startedAt.getTime() + ms).toISOString();
const lines = (transcript: FixtureLine[]) => transcript.map((line) => ({ speaker: line.speaker, text: line.text, at: at(line.atMs), ...(line.source ? { source: line.source } : {}) }));

describe("the notes prompt the desktop app rebuilds matches the server one", () => {
  it.each(fixture.cases)("$name", (entry) => {
    const { input } = entry;
    const prompt = buildNotesPrompt({
      title: input.title,
      template: input.template,
      myNotes: input.myNotes,
      transcript: lines(input.transcript),
      startedAt,
      ...(input.ownerName !== undefined ? { ownerName: input.ownerName } : {}),
      ...(input.glossary ? { glossary: input.glossary } : {}),
      ...(input.prints ? { prints: input.prints.map((print) => ({ label: print.label, at: at(print.atMs), ...(print.app ? { app: print.app } : {}), ...(print.window ? { window: print.window } : {}) })) } : {}),
    });
    expect(prompt).toBe(entry.prompt);
  });

  it("cuts the middle of a long transcript the same way", () => {
    expect(formatTranscriptForModel(lines(fixture.truncation.transcript), startedAt, fixture.truncation.maxChars)).toBe(fixture.truncation.text);
  });

  it("keeps the thermometer rules the app receives from the recipe", () => {
    expect(fixture.thermometerRules).toEqual(THERMOMETER_PROMPT_RULES);
  });
});
