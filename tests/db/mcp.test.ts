import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addFolderMemberByEmail, createFolder } from "@/lib/folders";
import { hashDeviceToken } from "@/lib/identity";
import {
  createMeeting,
  endMeeting,
  moveMeetingToTrash,
  saveGeneratedNotes,
  saveMyNotes,
  setMeetingSharing,
  upsertCaptionLines,
} from "@/lib/meetings";
import { createTemplate } from "@/lib/templates";
import { createDeviceToken, listDevices, revokeDevice } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type ToolOutcome = { isError: boolean; text: string; data: Record<string, unknown> };
type Listed = { id: string; title: string; summary: string | null; url: string; folder: string | null; template: string | null; mine: boolean };

const ENDPOINT = "http://aveia.test/api/mcp";
const BASE_TIME = Date.parse("2026-03-10T15:00:00.000Z");
const HOUR = 60 * 60 * 1000;

describe.skipIf(!hasTestDatabase)("MCP do ZumZum", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let dani: Person;
  let rafa: Person;
  let liaToken: string;
  let caioToken: string;
  let daniToken: string;
  let rafaToken: string;
  let liaExtensionToken: string;
  let folderId: string;
  let templateId: string;
  let privateId: string;
  let folderMeetingId: string;
  let notesOnlyId: string;
  let trashedId: string;
  let caioPrivateId: string;
  let longId: string;
  const previousEnv = { ...process.env };

  const post = async (token: string | null, body: unknown, headers: Record<string, string> = {}) => {
    const { POST } = await import("@/app/api/mcp/route");
    return POST(
      new Request(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
  };

  const rpc = async (token: string, method: string, params?: unknown) => {
    const response = await post(token, { jsonrpc: "2.0", id: 1, method, params });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  const tool = async (token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolOutcome> => {
    const { status, body } = await rpc(token, "tools/call", { name, arguments: args });
    expect(status).toBe(200);
    const result = body.result as { content: { type: string; text: string }[]; isError?: boolean };
    expect(result.content).toHaveLength(1);
    expect(result.content[0]?.type).toBe("text");
    const text = result.content[0]?.text ?? "";
    const isError = result.isError === true;
    return { isError, text, data: isError ? {} : (JSON.parse(text) as Record<string, unknown>) };
  };

  const titlesOf = (outcome: ToolOutcome) => (outcome.data.meetings as Listed[]).map((meeting) => meeting.title);

  const make = async (owner: Person, title: string, secret: string, hoursAfter: number, templateForNotes: string | null = null) => {
    const startedAt = new Date(BASE_TIME + hoursAfter * HOUR);
    const id = await createMeeting(database.pool, { ownerId: owner.id, title, source: "captions", now: startedAt });
    await upsertCaptionLines(database.pool, id, [
      { key: "a", speaker: "Caio Tavares", text: `palavra ${secret} dita na transcrição`, seenAt: startedAt.getTime() + 65_000 },
      { key: "b", speaker: "Marina de Fora", text: "sou convidada", seenAt: startedAt.getTime() + 70_000 },
    ]);
    await saveMyNotes(database.pool, id, `rascunho ${secret}cru`);
    await endMeeting(database.pool, id, "stopped", new Date(startedAt.getTime() + 30 * 60 * 1000));
    await saveGeneratedNotes(
      database.pool,
      id,
      { summary: `resumo de ${title}`, sections: [{ title: "Decisões", items: [{ text: "seguir com o piloto", mine: true }] }], templateName: templateForNotes ? "Roda de produto" : "Reunião de time", model: "fake" },
      templateForNotes,
    );
    await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = $1", [id]);
    return id;
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com,parceira.com.br";
    process.env.AVEIA_ADMIN_EMAILS = "lia.moreira@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_PUBLIC_URL;
    delete process.env.AI_GATEWAY_API_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    dani = await insertUser(database.pool, "dani.prado@parceira.com.br", "Dani Prado");
    rafa = await insertUser(database.pool, "rafa.lopes@exemplo.com", "Rafa Lopes");
    liaToken = (await createDeviceToken(database.pool, lia.id, "Claude da Lia", "mcp")).token;
    caioToken = (await createDeviceToken(database.pool, caio.id, "Claude do Caio", "mcp")).token;
    daniToken = (await createDeviceToken(database.pool, dani.id, "Claude da Dani", "mcp")).token;
    rafaToken = (await createDeviceToken(database.pool, rafa.id, "Claude do Rafa", "mcp")).token;
    liaExtensionToken = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
    folderId = await createFolder(database.pool, lia.id, "Produto");
    await addFolderMemberByEmail(database.pool, folderId, lia, caio.email);
    templateId = await createTemplate(database.pool, lia.id, {
      name: "Roda de produto",
      context: "",
      sections: [{ title: "Decisões", instruction: "" }],
      titleKeywords: [],
      folderId: null,
    });

    privateId = await make(lia, "Privada", "abacaxi", 0);
    folderMeetingId = await make(lia, "Da pasta", "banana", 24, templateId);
    notesOnlyId = await make(lia, "Só notas", "caju", 48);
    trashedId = await make(lia, "Na lixeira", "goiaba", 72);
    caioPrivateId = await make(caio, "Do Caio", "figo", 96);
    await setMeetingSharing(database.pool, folderMeetingId, { visibility: "folder", folderId, shareTranscript: true });
    await setMeetingSharing(database.pool, notesOnlyId, { visibility: "folder", folderId, shareTranscript: false });
    await setMeetingSharing(database.pool, trashedId, { visibility: "folder", folderId, shareTranscript: true });
    await moveMeetingToTrash(database.pool, trashedId);

    longId = await createMeeting(database.pool, { ownerId: rafa.id, title: "Longa", source: "captions", now: new Date(BASE_TIME) });
    await upsertCaptionLines(
      database.pool,
      longId,
      Array.from({ length: 320 }, (_, index) => ({
        key: `k${index}`,
        speaker: "Rafa Lopes",
        text: `fala ${index} com pitanga`,
        seenAt: BASE_TIME + index * 1000,
      })),
    );
    for (let index = 0; index < 54; index += 1) {
      await createMeeting(database.pool, { ownerId: rafa.id, title: `Curta ${index}`, source: "captions", now: new Date(BASE_TIME + (index + 1) * 1000) });
    }
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  describe("protocolo pela rota", () => {
    it("initialize negocia a versão e anuncia só ferramentas", async () => {
      const { status, body } = await rpc(liaToken, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "teste", version: "1" } });
      expect(status).toBe(200);
      expect(body).toMatchObject({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "zumzum" } } });
      const newer = await rpc(liaToken, "initialize", { protocolVersion: "2025-06-18" });
      expect((newer.body.result as { protocolVersion: string }).protocolVersion).toBe("2025-06-18");
    });

    it("responde application/json e nunca guarda em cache", async () => {
      const response = await post(liaToken, { jsonrpc: "2.0", id: 1, method: "ping" });
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    });

    it("tools/list traz as seis ferramentas", async () => {
      const { body } = await rpc(liaToken, "tools/list");
      const tools = (body.result as { tools: { name: string }[] }).tools;
      expect(tools.map((entry) => entry.name)).toEqual(["list_meetings", "get_meeting", "get_transcript", "search_transcripts", "list_folders", "list_templates"]);
    });

    it("notificação dá 202 sem corpo", async () => {
      const response = await post(liaToken, { jsonrpc: "2.0", method: "notifications/initialized" });
      expect(response.status).toBe(202);
      expect(await response.text()).toBe("");
    });

    it("método desconhecido dá -32601 e ferramenta desconhecida dá -32602", async () => {
      expect((await rpc(liaToken, "prompts/list")).body).toMatchObject({ error: { code: -32601 } });
      expect((await rpc(liaToken, "tools/call", { name: "delete_everything", arguments: {} })).body).toMatchObject({ error: { code: -32602 } });
    });

    it("JSON inválido dá -32700", async () => {
      const response = await post(liaToken, "{nem json");
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32700 } });
    });

    it("lote devolve uma resposta por pergunta", async () => {
      const response = await post(liaToken, [
        { jsonrpc: "2.0", id: "a", method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: "b", method: "tools/call", params: { name: "list_folders", arguments: {} } },
      ]);
      expect(response.status).toBe(200);
      const responses = (await response.json()) as { id: string }[];
      expect(responses.map((entry) => entry.id)).toEqual(["a", "b"]);
    });

    it("GET e DELETE dão 405", async () => {
      const { GET, DELETE } = await import("@/app/api/mcp/route");
      const got = GET();
      expect(got.status).toBe(405);
      expect(got.headers.get("allow")).toBe("POST");
      expect(DELETE().status).toBe(405);
    });

    it("Origin de outro site é recusado, a própria origem passa", async () => {
      const foreign = await post(liaToken, { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://site-qualquer.com", host: "aveia.test" });
      expect(foreign.status).toBe(403);
      const garbage = await post(liaToken, { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "null", host: "aveia.test" });
      expect(garbage.status).toBe(403);
      const own = await post(liaToken, { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "http://aveia.test", host: "aveia.test" });
      expect(own.status).toBe(200);
      process.env.AVEIA_PUBLIC_URL = "https://aveia.exemplo.com";
      try {
        const rebound = await post(liaToken, { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "http://aveia.test", host: "aveia.test" });
        expect(rebound.status).toBe(403);
        const configured = await post(liaToken, { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://aveia.exemplo.com", host: "interno:3000" });
        expect(configured.status).toBe(200);
      } finally {
        delete process.env.AVEIA_PUBLIC_URL;
      }
    });

    it("corpo acima do limite dá 413", async () => {
      const response = await post(liaToken, { jsonrpc: "2.0", id: 1, method: "ping", params: { filler: "x".repeat(70 * 1024) } });
      expect(response.status).toBe(413);
    });
  });

  describe("identidade", () => {
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };

    it("sem token dá 401 com WWW-Authenticate: Bearer", async () => {
      const response = await post(null, ping);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toMatch(/^Bearer/);
      const malformed = await post(null, ping, { authorization: "Bearer qualquer-coisa" });
      expect(malformed.status).toBe(401);
      expect(malformed.headers.get("www-authenticate")).toMatch(/^Bearer/);
    });

    it("points the 401 at the OAuth discovery only when the assistant login is on", async () => {
      delete process.env.AVEIA_TOKEN_KEY;
      expect((await post(null, ping)).headers.get("www-authenticate")).toBe('Bearer realm="aveia"');
      process.env.AVEIA_TOKEN_KEY = "k".repeat(44);
      process.env.AVEIA_PUBLIC_URL = "https://aveia.exemplo.com";
      try {
        expect((await post(null, ping)).headers.get("www-authenticate")).toBe(
          'Bearer realm="aveia", resource_metadata="https://aveia.exemplo.com/.well-known/oauth-protected-resource/api/mcp"',
        );
      } finally {
        delete process.env.AVEIA_TOKEN_KEY;
        delete process.env.AVEIA_PUBLIC_URL;
      }
    });

    it("header do proxy forjado, sem token, dá 401", async () => {
      const response = await post(null, ping, { "x-auth-request-email": lia.email });
      expect(response.status).toBe(401);
    });

    it("token de extensão não entra no MCP, e token do MCP não entra na extensão", async () => {
      expect((await post(liaExtensionToken, ping)).status).toBe(401);
      const { GET } = await import("@/app/api/ext/me/route");
      const asExtension = await GET(new Request("http://aveia.test/api/ext/me", { headers: { authorization: `Bearer ${liaToken}` } }));
      expect(asExtension.status).toBe(401);
      const rightKind = await GET(new Request("http://aveia.test/api/ext/me", { headers: { authorization: `Bearer ${liaExtensionToken}` } }));
      expect(rightKind.status).toBe(200);
    });

    it("token revogado para de valer", async () => {
      const temporary = await createDeviceToken(database.pool, lia.id, "Temporário", "mcp");
      expect((await post(temporary.token, ping)).status).toBe(200);
      expect(await revokeDevice(database.pool, lia.id, temporary.device.id)).toBe(false);
      expect(await revokeDevice(database.pool, caio.id, temporary.device.id, "mcp")).toBe(false);
      expect(await revokeDevice(database.pool, lia.id, temporary.device.id, "mcp")).toBe(true);
      expect((await post(temporary.token, ping)).status).toBe(401);
    });

    it("quem responde é o dono do token, mesmo com header de outra pessoa", async () => {
      const response = await post(liaToken, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_meetings", arguments: { scope: "mine" } } }, { "x-auth-request-email": caio.email });
      const body = (await response.json()) as { result: { content: { text: string }[] } };
      const titles = (JSON.parse(body.result.content[0]!.text) as { meetings: Listed[] }).meetings.map((meeting) => meeting.title);
      expect(titles).toContain("Privada");
      expect(titles).not.toContain("Do Caio");
    });

    it("o token fica só como hash, com o tipo certo, e o uso atualiza last_used_at", async () => {
      const rows = await database.pool.query<{ kind: string; last_used_at: Date | null }>(
        "SELECT kind, last_used_at FROM device_tokens WHERE token_hash = $1",
        [hashDeviceToken(liaToken)],
      );
      expect(rows.rows[0]?.kind).toBe("mcp");
      expect(rows.rows[0]?.last_used_at).toBeInstanceOf(Date);
      const leaked = await database.pool.query("SELECT count(*)::int AS total FROM device_tokens WHERE token_hash = $1", [liaToken]);
      expect(leaked.rows[0].total).toBe(0);
      const extension = await database.pool.query<{ kind: string }>("SELECT kind FROM device_tokens WHERE token_hash = $1", [hashDeviceToken(liaExtensionToken)]);
      expect(extension.rows[0]?.kind).toBe("extension");
    });

    it("a lista de dispositivos da extensão não mostra tokens do MCP e vice-versa", async () => {
      expect((await listDevices(database.pool, lia.id)).map((device) => device.label)).toEqual(["Chrome da Lia"]);
      expect((await listDevices(database.pool, lia.id, "mcp")).map((device) => device.label)).toEqual(["Claude da Lia"]);
      const context = { params: Promise.resolve({}) };
      const devices = await (await import("@/app/api/devices/route")).GET(
        new Request("http://aveia.test/api/devices", { headers: { "x-auth-request-email": lia.email } }),
        context,
      );
      expect(JSON.stringify(await devices.json())).not.toContain("Claude da Lia");
      const assistants = await (await import("@/app/api/assistant-tokens/route")).GET(
        new Request("http://aveia.test/api/assistant-tokens", { headers: { "x-auth-request-email": lia.email } }),
        context,
      );
      const listed = (await assistants.json()) as { tokens: { label: string }[] };
      expect(listed.tokens.map((entry) => entry.label)).toEqual(["Claude da Lia"]);
    });

    it("a tela gera token do MCP pela rota normal, que não aceita bearer", async () => {
      const { POST } = await import("@/app/api/assistant-tokens/route");
      const context = { params: Promise.resolve({}) };
      const request = (headers: Record<string, string>) =>
        new Request("http://aveia.test/api/assistant-tokens", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ label: "Pela tela" }) });
      expect((await POST(request({ authorization: `Bearer ${liaToken}` }), context)).status).toBe(401);
      const created = await POST(request({ "x-auth-request-email": dani.email }), context);
      expect(created.status).toBe(201);
      const payload = (await created.json()) as { token: string; entry: { id: string; label: string } };
      expect(payload.token).toMatch(/^aveia_mcp_/);
      expect(payload.entry.label).toBe("Pela tela");
      expect((await post(payload.token, ping)).status).toBe(200);
      const { DELETE } = await import("@/app/api/assistant-tokens/[id]/route");
      const revoked = await DELETE(
        new Request(`http://aveia.test/api/assistant-tokens/${payload.entry.id}`, { method: "DELETE", headers: { "x-auth-request-email": dani.email } }),
        { params: Promise.resolve({ id: payload.entry.id }) },
      );
      expect(revoked.status).toBe(200);
      expect((await post(payload.token, ping)).status).toBe(401);
    });
  });

  describe("autorização por ferramenta", () => {
    it("list_meetings traz as minhas e as compartilhadas, nunca a privada de outra pessoa nem a lixeira", async () => {
      expect(titlesOf(await tool(liaToken, "list_meetings"))).toEqual(["Só notas", "Da pasta", "Privada"]);
      expect(titlesOf(await tool(caioToken, "list_meetings"))).toEqual(["Do Caio", "Só notas", "Da pasta"]);
      expect(titlesOf(await tool(caioToken, "list_meetings", { scope: "shared" }))).toEqual(["Só notas", "Da pasta"]);
      expect(titlesOf(await tool(caioToken, "list_meetings", { scope: "mine" }))).toEqual(["Do Caio"]);
      expect(titlesOf(await tool(daniToken, "list_meetings"))).toEqual([]);
    });

    it("list_meetings devolve os campos combinados", async () => {
      const outcome = await tool(caioToken, "list_meetings", { query: "banana" });
      expect(outcome.data.meetings).toEqual([
        {
          id: folderMeetingId,
          title: "Da pasta",
          startedAt: new Date(BASE_TIME + 24 * HOUR).toISOString(),
          durationSeconds: 1800,
          owner: "Lia Moreira",
          mine: false,
          folder: "Produto",
          template: "Roda de produto",
          state: "ready",
          visibility: "folder",
          summary: "resumo de Da pasta",
          url: `http://aveia.test/n/${folderMeetingId}`,
        },
      ]);
    });

    it("get_meeting não abre reunião privada de outra pessoa, nem lixeira, nem id inventado", async () => {
      for (const [token, id] of [
        [caioToken, privateId],
        [daniToken, folderMeetingId],
        [liaToken, caioPrivateId],
        [liaToken, trashedId],
        [caioToken, trashedId],
        [liaToken, "naoexiste99"],
        [liaToken, "../../etc/passwd"],
      ] as const) {
        const outcome = await tool(token, "get_meeting", { id });
        expect(outcome.isError, id).toBe(true);
        expect(outcome.text).toContain("Não encontrei essa reunião");
        expect(outcome.text).not.toContain("abacaxi");
      }
    });

    it("get_meeting entrega notas por seção, falantes e a URL; anotações cruas só para o dono", async () => {
      const mine = await tool(liaToken, "get_meeting", { id: folderMeetingId });
      expect(mine.data).toMatchObject({
        id: folderMeetingId,
        title: "Da pasta",
        url: `http://aveia.test/n/${folderMeetingId}`,
        owner: "Lia Moreira",
        yourAccess: "owner",
        folder: "Produto",
        template: "Roda de produto",
        summary: "resumo de Da pasta",
        sections: [{ title: "Decisões", items: ["seguir com o piloto"] }],
        speakers: ["Caio Tavares", "Marina de Fora"],
        myNotes: "rascunho bananacru",
        transcriptAvailable: true,
      });
      expect(mine.data).not.toHaveProperty("transcript");
      const shared = await tool(caioToken, "get_meeting", { id: folderMeetingId, include_transcript: true });
      expect(shared.data).toMatchObject({ yourAccess: "folder", transcriptAvailable: true });
      expect(shared.data).not.toHaveProperty("myNotes");
      expect(shared.text).not.toContain("bananacru");
      expect(shared.data.transcript).toMatchObject({
        total: 2,
        count: 2,
        nextOffset: null,
        lines: [
          { n: 1, at: "01:05", speaker: "Caio Tavares", text: "palavra banana dita na transcrição" },
          { n: 2, at: "01:10", speaker: "Marina de Fora", text: "sou convidada" },
        ],
      });
    });

    it("compartilhar só as notas esconde a transcrição em todas as ferramentas", async () => {
      const opened = await tool(caioToken, "get_meeting", { id: notesOnlyId, include_transcript: true });
      expect(opened.isError).toBe(false);
      expect(opened.data).toMatchObject({ transcriptAvailable: false, speakers: [], summary: "resumo de Só notas" });
      expect(opened.data).not.toHaveProperty("transcript");
      expect(opened.data).not.toHaveProperty("myNotes");
      expect(opened.text).not.toContain("caju");
      const transcript = await tool(caioToken, "get_transcript", { id: notesOnlyId });
      expect(transcript.isError).toBe(true);
      expect(transcript.text).toContain("só as notas");
      expect(transcript.text).not.toContain("caju");
      expect((await tool(caioToken, "search_transcripts", { query: "caju" })).data).toMatchObject({ count: 0, results: [] });
      expect(titlesOf(await tool(caioToken, "list_meetings", { query: "caju" }))).toEqual([]);
      expect(titlesOf(await tool(caioToken, "list_meetings", { query: "cajucru" }))).toEqual([]);
      const owner = await tool(liaToken, "get_transcript", { id: notesOnlyId });
      expect(owner.data).toMatchObject({ total: 2, count: 2 });
      expect((await tool(liaToken, "search_transcripts", { query: "caju" })).data).toMatchObject({ count: 1 });
    });

    it("search_transcripts só acha fala de reunião que a pessoa pode ler, com reunião, falante e horário", async () => {
      expect((await tool(caioToken, "search_transcripts", { query: "abacaxi" })).data).toMatchObject({ count: 0 });
      expect((await tool(liaToken, "search_transcripts", { query: "figo" })).data).toMatchObject({ count: 0 });
      expect((await tool(liaToken, "search_transcripts", { query: "goiaba" })).data).toMatchObject({ count: 0 });
      expect((await tool(caioToken, "search_transcripts", { query: "goiaba" })).data).toMatchObject({ count: 0 });
      expect((await tool(daniToken, "search_transcripts", { query: "banana" })).data).toMatchObject({ count: 0 });
      const found = await tool(caioToken, "search_transcripts", { query: "BANANA" });
      expect(found.data).toEqual({
        query: "BANANA",
        count: 1,
        truncated: false,
        results: [
          {
            meetingId: folderMeetingId,
            meetingTitle: "Da pasta",
            meetingStartedAt: new Date(BASE_TIME + 24 * HOUR).toISOString(),
            url: `http://aveia.test/n/${folderMeetingId}`,
            speaker: "Caio Tavares",
            at: "01:05",
            saidAt: new Date(BASE_TIME + 24 * HOUR + 65_000).toISOString(),
            text: "palavra banana dita na transcrição",
          },
        ],
      });
      const convidada = await tool(caioToken, "search_transcripts", { query: "sou convidada" });
      expect((convidada.data.results as { meetingTitle: string }[]).map((hit) => hit.meetingTitle).sort()).toEqual(["Da pasta", "Do Caio"]);
    });

    it("get_transcript não abre transcrição de reunião alheia nem da lixeira", async () => {
      expect((await tool(caioToken, "get_transcript", { id: privateId })).isError).toBe(true);
      expect((await tool(liaToken, "get_transcript", { id: trashedId })).isError).toBe(true);
      expect((await tool(daniToken, "get_transcript", { id: folderMeetingId })).isError).toBe(true);
    });

    it("quem sai da pasta perde o acesso na chamada seguinte", async () => {
      await addFolderMemberByEmail(database.pool, folderId, lia, dani.email);
      expect(titlesOf(await tool(daniToken, "list_meetings"))).toEqual(["Só notas", "Da pasta"]);
      await database.pool.query("UPDATE folder_members SET removed_at = now() WHERE folder_id = $1 AND user_id = $2", [folderId, dani.id]);
      expect(titlesOf(await tool(daniToken, "list_meetings"))).toEqual([]);
      expect((await tool(daniToken, "get_meeting", { id: folderMeetingId })).isError).toBe(true);
      expect((await tool(daniToken, "list_folders")).data).toMatchObject({ count: 0 });
    });

    it("list_folders e list_templates só mostram o que é da pessoa", async () => {
      const liaFolders = await tool(liaToken, "list_folders");
      expect(liaFolders.data).toEqual({
        count: 1,
        folders: [{ id: folderId, name: "Produto", meetingCount: 2, memberCount: 2, url: `http://aveia.test/times/${folderId}` }],
      });
      const liaTemplates = (await tool(liaToken, "list_templates")).data.templates as { name: string; kind: string; sections: { title: string }[] }[];
      expect(liaTemplates.map((template) => `${template.kind}:${template.name}`).sort()).toEqual(["embutido:Conversa com parceiro", "embutido:Entrevista", "embutido:Reunião de time", "pessoal:Roda de produto"]);
      expect(liaTemplates.find((template) => template.name === "Reunião de time")?.sections.map((section) => section.title)).toEqual(["Decisões", "Próximos passos", "Ficou em aberto"]);
      const caioTemplates = (await tool(caioToken, "list_templates")).data.templates as { name: string }[];
      expect(caioTemplates.map((template) => template.name)).not.toContain("Roda de produto");
    });
  });

  describe("filtros, paginação e tetos", () => {
    it("filtra por pasta, modelo e período", async () => {
      expect(titlesOf(await tool(liaToken, "list_meetings", { folder: "produto" }))).toEqual(["Só notas", "Da pasta"]);
      expect(titlesOf(await tool(liaToken, "list_meetings", { folder: folderId }))).toEqual(["Só notas", "Da pasta"]);
      expect(titlesOf(await tool(liaToken, "list_meetings", { template: "roda de produto" }))).toEqual(["Da pasta"]);
      expect(titlesOf(await tool(liaToken, "list_meetings", { template: templateId }))).toEqual(["Da pasta"]);
      expect(titlesOf(await tool(caioToken, "list_meetings", { template: "Roda de produto" }))).toEqual(["Da pasta"]);
      expect(titlesOf(await tool(liaToken, "list_meetings", { template: "Reunião de time" }))).toEqual(["Só notas", "Privada"]);
      expect(titlesOf(await tool(liaToken, "list_meetings", { since: "2026-03-11", until: "2026-03-11" }))).toEqual(["Da pasta"]);
      expect(titlesOf(await tool(liaToken, "list_meetings", { since: "2026-03-12T00:00:00-03:00" }))).toEqual(["Só notas"]);
      expect(titlesOf(await tool(liaToken, "list_meetings", { until: "2026-03-10" }))).toEqual(["Privada"]);
    });

    it("parâmetro torto volta como erro de ferramenta, em português", async () => {
      for (const args of [{ folder: "Pasta que não existe" }, { scope: "trash" }, { since: "ontem" }, { limit: 0 }, { limit: "dez" }, { limit: 2.5 }, { cursor: "inventado" }, { query: 42 }]) {
        const outcome = await tool(liaToken, "list_meetings", args);
        expect(outcome.isError, JSON.stringify(args)).toBe(true);
        expect(outcome.text.length).toBeGreaterThan(10);
      }
      expect((await tool(liaToken, "get_meeting", {})).isError).toBe(true);
      expect((await tool(liaToken, "search_transcripts", { query: "a" })).isError).toBe(true);
      expect((await tool(rafaToken, "get_transcript", { id: longId, offset: -1 })).isError).toBe(true);
      expect((await tool(liaToken, "list_meetings", { folder: "Engenharia" })).text).toContain("Não encontrei esse time");
    });

    it("o cursor percorre tudo sem repetir nem pular", async () => {
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let round = 0; round < 10; round += 1) {
        const outcome: ToolOutcome = await tool(liaToken, "list_meetings", cursor ? { limit: 2, cursor } : { limit: 2 });
        seen.push(...titlesOf(outcome));
        cursor = outcome.data.nextCursor as string | null;
        if (!cursor) break;
      }
      expect(seen).toEqual(["Só notas", "Da pasta", "Privada"]);
    });

    it("list_meetings tem teto de 50 por chamada", async () => {
      const first = await tool(rafaToken, "list_meetings", { limit: 999 });
      expect(first.data.count).toBe(50);
      expect(typeof first.data.nextCursor).toBe("string");
      const second = await tool(rafaToken, "list_meetings", { limit: 999, cursor: first.data.nextCursor });
      expect(second.data.count).toBe(5);
      expect(second.data.nextCursor).toBeNull();
      const all = [...titlesOf(first), ...titlesOf(second)];
      expect(new Set(all).size).toBe(55);
      expect(all[0]).toBe("Curta 53");
      expect(all[54]).toBe("Longa");
      expect((await tool(rafaToken, "list_meetings")).data.count).toBe(20);
    });

    it("get_transcript pagina com offset, limit, total e teto por chamada", async () => {
      const first = await tool(rafaToken, "get_transcript", { id: longId, limit: 999 });
      expect(first.data).toMatchObject({ total: 320, offset: 0, count: 300, nextOffset: 300 });
      const second = await tool(rafaToken, "get_transcript", { id: longId, offset: 300, limit: 999 });
      expect(second.data).toMatchObject({ total: 320, offset: 300, count: 20, nextOffset: null });
      const lines = second.data.lines as { n: number; at: string; text: string }[];
      expect(lines[0]).toMatchObject({ n: 301, at: "05:00", text: "fala 300 com pitanga" });
      expect(lines[19]).toMatchObject({ n: 320, text: "fala 319 com pitanga" });
      const small = await tool(rafaToken, "get_transcript", { id: longId, offset: 10, limit: 5 });
      expect(small.data).toMatchObject({ count: 5, nextOffset: 15 });
      const beyond = await tool(rafaToken, "get_transcript", { id: longId, offset: 5000 });
      expect(beyond.data).toMatchObject({ total: 320, count: 0, nextOffset: null, lines: [] });
      expect((await tool(rafaToken, "get_transcript", { id: longId })).data.count).toBe(150);
      const inMeeting = await tool(rafaToken, "get_meeting", { id: longId, include_transcript: true });
      expect(inMeeting.data.transcript).toMatchObject({ total: 320, count: 300, nextOffset: 300 });
    });

    it("search_transcripts tem teto de 50 trechos e avisa quando cortou", async () => {
      const capped = await tool(rafaToken, "search_transcripts", { query: "pitanga", limit: 999 });
      expect(capped.data).toMatchObject({ count: 50, truncated: true });
      const few = await tool(rafaToken, "search_transcripts", { query: "pitanga", limit: 3 });
      expect(few.data).toMatchObject({ count: 3, truncated: true });
      const exact = await tool(rafaToken, "search_transcripts", { query: "fala 319 com" });
      expect(exact.data).toMatchObject({ count: 1, truncated: false });
    });
  });
});
