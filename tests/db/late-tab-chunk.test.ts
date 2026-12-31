import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMeeting, listTranscriptLines, replaceLinesWithWholePass } from "@/lib/meetings";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

describe.skipIf(!hasTestDatabase)("a browser tab chunk that arrives after the call was separated", () => {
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

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("is acknowledged so the browser drops it, and adds no line next to the separated voices", async () => {
    const startedAt = Date.now() - 10 * 60 * 1000;
    const id = await createMeeting(database.pool, { ownerId: owner.id, title: "Chamada", source: "audio", audioSources: ["mic", "tab"], now: new Date(startedAt) });
    await replaceLinesWithWholePass(database.pool, id, "tab", {
      startedAt,
      lines: () => [
        { speaker: "Pessoa 1", text: "bom dia, vamos começar", at: startedAt + 1_000 },
        { speaker: "Pessoa 2", text: "pode mandar a lista", at: startedAt + 60_000 },
      ],
    });
    const before = await listTranscriptLines(database.pool, id);
    const { POST } = await import("@/app/api/meetings/[id]/chunk/route");

    const response = await POST(
      new Request(`http://aveia.test/api/meetings/${id}/chunk?source=tab&at=${startedAt + 30_000}&ms=30000`, {
        method: "POST",
        headers: { "x-auth-request-email": owner.email, "content-type": "audio/webm", "content-length": "4" },
        body: new Uint8Array([1, 2, 3, 4]),
      }),
      { params: Promise.resolve({ id }) },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "transcribed", duplicate: true });
    expect(await listTranscriptLines(database.pool, id)).toEqual(before);
  });
});
