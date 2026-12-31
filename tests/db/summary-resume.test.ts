import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LIMITS } from "@/lib/config";
import { claimInterruptedSummaries, closeStaleMeetings } from "@/lib/jobs";
import { createMeeting, endMeeting, upsertCaptionLines } from "@/lib/meetings";
import { generateNotesForMeeting, type NotesModel } from "@/lib/notes/generate";
import { RESUMED_SUMMARY_MARK, trackSummaryRun } from "@/lib/summary-runs";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

const fakeModel: NotesModel = {
  id: "fake-model",
  async generate() {
    return { summary: "Fecharam o piloto.", sections: [{ title: "Decisões", items: [{ text: "Piloto em 5 escolas.", fromMyNotes: false }] }] };
  },
};

describe.skipIf(!hasTestDatabase)("a summary cut by a server restart comes back", () => {
  let database: TestDatabase;
  let owner: { id: string; email: string; name: string };
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    owner = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  async function summarizingMeeting(title: string, staleSeconds: number): Promise<string> {
    const id = await createMeeting(database.pool, { ownerId: owner.id, title, source: "captions" });
    await upsertCaptionLines(database.pool, id, [{ key: "a", speaker: "Caio Tavares", text: "vamos de piloto", seenAt: Date.now() }]);
    await endMeeting(database.pool, id, "stopped");
    await database.pool.query("UPDATE meetings SET updated_at = now() - make_interval(secs => $2) WHERE id = $1", [id, staleSeconds]);
    return id;
  }

  async function stateOf(id: string): Promise<{ state: string; summary_error: string | null }> {
    const result = await database.pool.query("SELECT state, summary_error FROM meetings WHERE id = $1", [id]);
    return result.rows[0];
  }

  it("claims a summary left behind by another process, once, with the owner name", async () => {
    const id = await summarizingMeeting("Cortada no deploy", LIMITS.summaryResumeSeconds + 30);

    const claimed = await claimInterruptedSummaries(database.pool);
    expect(claimed).toContainEqual({ id, ownerName: "Lia Moreira" });
    expect(await stateOf(id)).toEqual({ state: "summarizing", summary_error: RESUMED_SUMMARY_MARK });

    await database.pool.query("UPDATE meetings SET updated_at = now() - make_interval(secs => $2) WHERE id = $1", [id, LIMITS.summaryResumeSeconds + 30]);
    expect((await claimInterruptedSummaries(database.pool)).map((meeting) => meeting.id)).not.toContain(id);
  });

  it("leaves alone a summary that is still fresh or still running in this process", async () => {
    const fresh = await summarizingMeeting("Acabou de parar", 30);
    const running = await summarizingMeeting("Resumindo aqui", LIMITS.summaryResumeSeconds + 30);

    let release: () => void = () => {};
    const work = trackSummaryRun(running, () => new Promise<void>((resolve) => (release = resolve)));
    const claimed = (await claimInterruptedSummaries(database.pool)).map((meeting) => meeting.id);
    release();
    await work;

    expect(claimed).not.toContain(fresh);
    expect(claimed).not.toContain(running);
    expect(await stateOf(running)).toEqual({ state: "summarizing", summary_error: null });
  });

  it("never claims an app meeting that is still waiting for the app audio", async () => {
    const id = await createMeeting(database.pool, { ownerId: owner.id, title: "Esperando o app", source: "app", audioSources: ["mic"] });
    await endMeeting(database.pool, id, "receiving-app-audio");
    await database.pool.query("UPDATE meetings SET updated_at = now() - make_interval(secs => $2) WHERE id = $1", [id, LIMITS.summaryResumeSeconds + 30]);

    expect((await claimInterruptedSummaries(database.pool)).map((meeting) => meeting.id)).not.toContain(id);
  });

  it("keeps the resume mark while the resumed summary runs and clears it when the notes are ready", async () => {
    const id = await summarizingMeeting("Retomada", LIMITS.summaryResumeSeconds + 30);
    await claimInterruptedSummaries(database.pool);

    let markDuringRun: string | null = null;
    const watchingModel: NotesModel = {
      id: "fake-model",
      async generate(input) {
        markDuringRun = (await stateOf(id)).summary_error;
        return fakeModel.generate(input);
      },
    };
    const outcome = await generateNotesForMeeting(database.pool, id, { model: watchingModel });

    expect(outcome.ok).toBe(true);
    expect(markDuringRun).toBe(RESUMED_SUMMARY_MARK);
    expect(await stateOf(id)).toEqual({ state: "ready", summary_error: null });
  });

  it("a claimed summary is not failed by the stuck sweep, and a resumed one that stalls still fails later", async () => {
    const id = await summarizingMeeting("Retomada que travou", LIMITS.summarizingTimeoutSeconds + 30);
    await claimInterruptedSummaries(database.pool);

    expect((await closeStaleMeetings(database.pool)).unstuck).not.toContain(id);

    await database.pool.query("UPDATE meetings SET updated_at = now() - make_interval(secs => $2) WHERE id = $1", [id, LIMITS.summarizingTimeoutSeconds + 30]);
    expect((await claimInterruptedSummaries(database.pool)).map((meeting) => meeting.id)).not.toContain(id);
    expect((await closeStaleMeetings(database.pool)).unstuck).toContain(id);
    expect(await stateOf(id)).toEqual({ state: "summary-failed", summary_error: "model-error" });
  });

  it("logs every refused audio chunk with the reason and no audio content", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const id = await createMeeting(database.pool, { ownerId: owner.id, title: "Gravando", source: "audio", audioSources: ["mic"] });
    const { POST } = await import("@/app/api/meetings/[id]/chunk/route");

    const response = await POST(
      new Request(`http://aveia.test/api/meetings/${id}/chunk?source=speaker&at=1760000000000`, {
        method: "POST",
        headers: { "x-auth-request-email": owner.email, "content-type": "audio/webm", "content-length": "4" },
        body: new Uint8Array([1, 2, 3, 4]),
      }),
      { params: Promise.resolve({ id }) },
    );

    expect(response.status).toBe(400);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe(`[aveia] refused audio chunk for meeting ${id}: 400 bad-request source=speaker at=1760000000000 bytes=4`);
  });
});
