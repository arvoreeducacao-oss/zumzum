import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMeeting, endMeeting, saveGeneratedNotes } from "@/lib/meetings";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

const sentToModel = vi.hoisted(() => ({ calls: [] as { messages: { role: string; content: string }[] }[] }));

vi.mock("ai", () => ({
  streamText: (input: { messages: { role: string; content: string }[] }) => {
    sentToModel.calls.push({ messages: input.messages });
    return { toTextStreamResponse: () => new Response("ok") };
  },
}));

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

describe.skipIf(!hasTestDatabase)("conversation with the ask bar", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let meetingId: string;
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AI_GATEWAY_API_KEY = "test-key";
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Planejamento do trimestre", source: "captions" });
    await endMeeting(database.pool, meetingId, "stopped");
    await saveGeneratedNotes(
      database.pool,
      meetingId,
      { summary: "O piloto começa em março.", sections: [{ title: "Decisões", items: [{ text: "Piloto em 5 escolas", mine: false }] }], templateName: "Reunião de time", model: "fake" },
      null,
    );
    await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = $1", [meetingId]);
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  const post = (path: string, body: unknown) =>
    new Request(`http://aveia.test${path}`, {
      method: "POST",
      headers: { "x-auth-request-email": lia.email, "content-type": "application/json", origin: "http://aveia.test", host: "aveia.test", "sec-fetch-site": "same-origin" },
      body: JSON.stringify(body),
    });

  const history = [{ question: "O que decidimos sobre o piloto?", answer: "Começa em março, em 5 escolas." }];

  it("sends the earlier questions and answers when asking across meetings", async () => {
    sentToModel.calls.length = 0;
    const { POST } = await import("@/app/api/ask/route");
    const response = await POST(post("/api/ask", { question: "E quem escolhe as escolas?", history }), { params: Promise.resolve({}) });
    expect(response.status).toBe(200);
    const messages = sentToModel.calls[0]?.messages ?? [];
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[0]?.content).toContain("Planejamento do trimestre");
    expect(messages[0]?.content).toContain("Pergunta: O que decidimos sobre o piloto?");
    expect(messages[1]?.content).toBe("Começa em março, em 5 escolas.");
    expect(messages[2]?.content).toBe("Pergunta: E quem escolhe as escolas?");
  });

  it("sends the earlier questions and answers when asking about one meeting", async () => {
    sentToModel.calls.length = 0;
    const { POST } = await import("@/app/api/meetings/[id]/ask/route");
    const response = await POST(post(`/api/meetings/${meetingId}/ask`, { question: "E quem escolhe as escolas?", history }), { params: Promise.resolve({ id: meetingId }) });
    expect(response.status).toBe(200);
    const messages = sentToModel.calls[0]?.messages ?? [];
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[2]?.content).toBe("Pergunta: E quem escolhe as escolas?");
  });

  it("asks a single question when there is no history", async () => {
    sentToModel.calls.length = 0;
    const { POST } = await import("@/app/api/ask/route");
    await POST(post("/api/ask", { question: "O que decidimos?" }), { params: Promise.resolve({}) });
    expect(sentToModel.calls[0]?.messages).toHaveLength(1);
  });
});
