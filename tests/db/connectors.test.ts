import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { answerConnectorRequest, answerRelayJob, finishConnectorRequest, nextRelayJob, readConnectorRequest, readConnectorsForApp, startConnectorRequest } from "@/lib/connector-handlers";
import { connectorStatement } from "@/lib/connector-crypto";
import { revokeAssistantToken } from "@/lib/assistant-token-handlers";
import { createMeeting } from "@/lib/meetings";
import { oauthClientKey, signClientId } from "@/lib/oauth/clients";
import { readSealedHeads } from "@/lib/e2e-meetings";
import { exchangeAuthorizationCode } from "@/lib/oauth/codes";
import { errorResponse } from "@/lib/http";
import { createDeviceToken, type User } from "@/lib/users";
import { contentAad, loadSodium, signedMessage, toBase64Url, type SodiumApi } from "@/lib/web-seal";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type ToolOutcome = { isError: boolean; text: string; data: Record<string, unknown> };
type KeyPair = { publicKey: Uint8Array; privateKey: Uint8Array };

const BASE = "https://zumzum.exemplo.com";
const RESOURCE = `${BASE}/api/mcp`;
const POLEN_CALLBACK = "https://polen.exemplo.com/auth/mcp/callback";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(64);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const TITLE = "Revisão secreta do piloto Ipê";
const SUMMARY = "Ficou combinado lançar o piloto Ipê em março.";
const SPOKEN = "A senha do cofre é jabuticaba";
const OWNER_NOTES = "Lembrar de ligar para a escola Cedro";

describe.skipIf(!hasTestDatabase)("connector for encrypted meetings", () => {
  let database: TestDatabase;
  let sodium: SodiumApi;
  let lia: User;
  let caio: User;
  let liaBox: KeyPair;
  let liaSign: KeyPair;
  let caioBox: KeyPair;
  let appToken: string;
  let meetingId: string;
  let otherMeetingId: string;
  let clientId: string;
  let connectorToken = "";
  let connectorId = "";
  const previousEnv = { ...process.env };

  const authorization = (redirectUri = POLEN_CALLBACK) => ({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    state: "estado-1",
  });

  const routeInput = <Params>(user: User, url: string, params: Params, body?: unknown) => ({
    request: new Request(`${BASE}${url}`, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
    user,
    pool: database.pool,
    params,
  });

  const readJson = async (response: Response) => (await response.json()) as Record<string, unknown>;

  const run = async (work: Promise<Response>): Promise<Response> => {
    try {
      return await work;
    } catch (error) {
      return errorResponse(error);
    }
  };

  const mcp = async (token: string, method: string, params?: unknown) => {
    const { POST } = await import("@/app/api/mcp/route");
    const response = await POST(new Request(RESOURCE, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }));
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  const tool = async (token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolOutcome> => {
    const { status, body } = await mcp(token, "tools/call", { name, arguments: args });
    expect(status).toBe(200);
    const result = body.result as { content: { text: string }[]; isError?: boolean };
    const text = result.content[0]?.text ?? "";
    return { isError: result.isError === true, text, data: result.isError ? {} : (JSON.parse(text) as Record<string, unknown>) };
  };

  const seal = (key: Uint8Array, scope: string, field: string, text: string) => {
    const nonce = sodium.randombytes_buf(24);
    const body = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(text, contentAad(scope, field), null, nonce, key);
    const joined = new Uint8Array(nonce.length + body.length);
    joined.set(nonce, 0);
    joined.set(body, nonce.length);
    return `e2e:v1:${toBase64Url(sodium, joined)}`;
  };

  const sealedMeeting = async (owner: User, title: string, spoken: string, startedAt: Date, summary = SUMMARY) => {
    const id = await createMeeting(database.pool, { ownerId: owner.id, title: "", source: "audio", now: startedAt });
    await database.pool.query("UPDATE meetings SET state = 'ready', ended_at = $2, seconds = 1800 WHERE id = $1", [id, new Date(startedAt.getTime() + 1_800_000)]);
    const keys = { owner: sodium.randombytes_buf(32), summary: sodium.randombytes_buf(32), transcript: sodium.randombytes_buf(32) };
    const scope = id.toLowerCase();
    const fields = {
      title: seal(keys.summary, scope, "title", title),
      summary: seal(keys.summary, scope, "summary", JSON.stringify({ summary, sections: [{ title: "Decisões", items: [{ text: "Lançar em março", mine: true }] }], templateName: "Geral", model: "m" })),
      participants: seal(keys.summary, scope, "participants", JSON.stringify([{ name: "Lia Moreira", email: owner.email }])),
      speakers: seal(keys.transcript, scope, "speakers", JSON.stringify({ "0": "Lia Moreira", "1": "Caio Tavares" })),
      ownerNotes: seal(keys.owner, scope, "ownerNotes", OWNER_NOTES),
    };
    await database.pool.query("INSERT INTO meeting_e2e (meeting_id, sealed_fields) VALUES ($1, $2::jsonb)", [id, JSON.stringify(fields)]);
    for (const kind of ["owner", "summary", "transcript"] as const) {
      await database.pool.query("INSERT INTO meeting_key_wraps (meeting_id, kind, user_id, key_version, wrap) VALUES ($1, $2, $3, 1, $4)", [id, kind, owner.id, Buffer.from(sodium.crypto_box_seal(keys[kind], (owner.id === lia.id ? liaBox : caioBox).publicKey))]);
    }
    const lines = [
      { speaker: 0, text: "Bom dia, vamos começar", startMs: 1000, endMs: 3000 },
      { speaker: 1, text: spoken, startMs: 65_000, endMs: 68_000 },
    ];
    await database.pool.query("INSERT INTO meeting_transcript_blocks (meeting_id, minute, sealed) VALUES ($1, 0, $2), ($1, 1, $3)", [
      id,
      seal(keys.transcript, scope, "transcript/0", JSON.stringify([lines[0]])),
      seal(keys.transcript, scope, "transcript/1", JSON.stringify([lines[1]])),
    ]);
    return id;
  };

  beforeAll(async () => {
    sodium = await loadSodium();
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_TOKEN_KEY = "k".repeat(44);
    process.env.AVEIA_PUBLIC_URL = BASE;
    process.env.AVEIA_E2E = "off";
    process.env.AVEIA_E2E_EMAILS = "lia.moreira@exemplo.com";
    process.env.AVEIA_POLEN_ORIGINS = "https://polen.exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = { ...(await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira")), defaultFolderId: null, avatarUrl: null } as User;
    caio = { ...(await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares")), defaultFolderId: null, avatarUrl: null } as User;
    liaBox = sodium.crypto_box_keypair();
    liaSign = sodium.crypto_sign_keypair();
    const identity = Buffer.concat([Buffer.from(liaBox.publicKey), Buffer.from(liaSign.publicKey)]);
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [lia.id, identity, Buffer.alloc(64, 1)]);
    caioBox = sodium.crypto_box_keypair();
    const caioIdentity = Buffer.concat([Buffer.from(caioBox.publicKey), Buffer.from(sodium.crypto_sign_keypair().publicKey)]);
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [caio.id, caioIdentity, Buffer.alloc(64, 1)]);
    appToken = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    meetingId = await sealedMeeting(lia, TITLE, SPOKEN, new Date("2026-12-10T14:00:00.000Z"));
    otherMeetingId = await sealedMeeting(lia, "Conversa de outubro", "nada a ver", new Date("2026-10-01T14:00:00.000Z"), "Sem novidades.");
    clientId = signClientId({ name: "Pólen", redirectUris: [POLEN_CALLBACK] }, oauthClientKey() as Buffer);
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  const fakeApp = async (answerWith: (message: string) => Record<string, unknown>) => {
    const polled = await run(nextRelayJob(routeInput(lia, "/api/app/connectors/relay", {})));
    if (polled.status === 204) return null;
    const { job } = (await readJson(polled)) as { job: { id: string; connector: { id: string; clientName: string; signature: string }; message: string } };
    const signed = sodium.crypto_sign_verify_detached(
      sodium.from_base64(job.connector.signature, sodium.base64_variants.URLSAFE_NO_PADDING),
      signedMessage("connector-relay", connectorStatement(job.connector.id, job.connector.clientName)),
      liaSign.publicKey,
    );
    const answered = await run(answerRelayJob(routeInput(lia, `/api/app/connectors/relay/${job.id}`, { id: job.id }, { result: answerWith(job.message) })));
    return { job, signed, answered: answered.status };
  };

  it("asks the app to approve and hands Pólen an ordinary token", async () => {
    const browserKey = toBase64Url(sodium, sodium.randombytes_buf(32));
    const started = await run(startConnectorRequest(routeInput(lia, "/api/oauth/connector-requests", {}, { authorization: authorization(), browserKey })));
    expect(started.status).toBe(201);
    const requestId = (await readJson(started)).id as string;
    expect((await readJson(await run(readConnectorRequest(routeInput(lia, "", { id: requestId }))))).status).toBe("waiting");
    expect((await run(finishConnectorRequest(routeInput(lia, "", { id: requestId }, {})))).status).toBe(409);

    const listed = await readJson(await run(readConnectorsForApp(routeInput(lia, "/api/app/connectors", {}))));
    expect(listed.requests).toEqual([expect.objectContaining({ id: requestId, clientName: "Pólen", host: "polen.exemplo.com", browserKey })]);

    const approval = (signer: KeyPair) => ({
      decision: "allow",
      signature: toBase64Url(sodium, sodium.crypto_sign_detached(signedMessage("connector-relay", connectorStatement(requestId, "Pólen")), signer.privateKey)),
    });
    expect((await run(answerConnectorRequest(routeInput(lia, "", { id: requestId }, approval(sodium.crypto_sign_keypair()))))).status).toBe(400);
    const approved = await run(answerConnectorRequest(routeInput(lia, "", { id: requestId }, approval(liaSign))));
    expect(approved.status).toBe(200);
    connectorId = (await readJson(approved)).connectorId as string;
    expect(connectorId).toBe(requestId);

    const issued = await readJson(await run(finishConnectorRequest(routeInput(lia, "", { id: requestId }, {}))));
    expect(issued.redirectUri).toBe(POLEN_CALLBACK);
    const tokenParams = (code: string) => new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: POLEN_CALLBACK, client_id: clientId, code_verifier: VERIFIER });
    const exchanged = await exchangeAuthorizationCode(database.pool, tokenParams(issued.code as string), oauthClientKey() as Buffer, RESOURCE, Date.now());
    expect(exchanged.status).toBe(200);
    connectorToken = exchanged.body.access_token as string;
    expect(connectorToken).toMatch(/^aveia_mcp_[A-Za-z0-9_-]+$/);
    expect((await readJson(await run(readConnectorRequest(routeInput(lia, "", { id: requestId }))))).status).toBe("used");
    const connectors = (await readJson(await run(readConnectorsForApp(routeInput(lia, "/api/app/connectors", {}))))).connectors as Record<string, unknown>[];
    expect(connectors).toEqual([expect.objectContaining({ id: connectorId, clientName: "Pólen", connected: true })]);
    expect(connectors[0]).not.toHaveProperty("publicKey");
  });

  it("tells Pólen to open the app when the app is closed", async () => {
    const locked = await tool(connectorToken, "get_meeting", { id: meetingId });
    expect(locked.data).toMatchObject({ id: meetingId, title: "Reunião cifrada", locked: true, endToEnd: true });
    expect(locked.data.lockedNote).toContain("abra o app do ZumZum no computador");
    expect(locked.text).not.toContain("Ipê");
    const plain = (await createDeviceToken(database.pool, lia.id, "Outro assistente", "mcp")).token;
    expect((await tool(plain, "get_meeting", { id: meetingId })).data.lockedNote).toBe("Esta reunião é cifrada de ponta a ponta. Ela abre só no app do ZumZum no computador.");
  });

  it("relays the question to the open app, which checks the approval and answers", async () => {
    const first = fakeApp((message) => {
      const parsed = JSON.parse(message) as { method: string; params: { name: string; arguments: Record<string, unknown> } };
      expect(parsed.method).toBe("tools/call");
      expect(parsed.params).toEqual({ name: "get_meeting", arguments: { id: meetingId } });
      return { content: [{ type: "text", text: JSON.stringify({ id: meetingId, title: TITLE, summary: SUMMARY }) }] };
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const asked = tool(connectorToken, "get_meeting", { id: meetingId });
    const [relayed, answered] = await Promise.all([first, asked]);
    expect(relayed).toMatchObject({ signed: true, answered: 200 });
    expect(relayed!.job.connector).toMatchObject({ id: connectorId, clientName: "Pólen" });
    expect(answered.data).toEqual({ id: meetingId, title: TITLE, summary: SUMMARY });
  });

  it("stores and logs no meeting text that went through the relay", async () => {
    const log = vi.spyOn(console, "log");
    const error = vi.spyOn(console, "error");
    const warn = vi.spyOn(console, "warn");
    const app = fakeApp(() => ({ content: [{ type: "text", text: JSON.stringify({ results: [{ text: SPOKEN }] }) }] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const [, searched] = await Promise.all([app, tool(connectorToken, "search_transcripts", { query: "jabuticaba" })]);
    expect(searched.text).toContain(SPOKEN);
    const printed = [...log.mock.calls, ...error.mock.calls, ...warn.mock.calls].map((call) => JSON.stringify(call)).join("\n");
    expect(printed).not.toContain("jabuticaba");
    log.mockRestore();
    error.mockRestore();
    warn.mockRestore();
    const tables = await database.pool.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'");
    expect(tables.rows.map((row) => row.table_name)).not.toContain("meeting_connector_wraps");
    for (const { table_name: table } of tables.rows) {
      const rows = await database.pool.query<{ row: string }>(`SELECT to_jsonb(t)::text AS row FROM "${table}" t`);
      for (const { row } of rows.rows) {
        for (const needle of [TITLE, SUMMARY, SPOKEN, OWNER_NOTES, "jabuticaba"]) expect(row.includes(needle), `${table} guarda ${needle.slice(0, 12)}`).toBe(false);
      }
    }
    const columns = await database.pool.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name IN ('connector_keys', 'connector_requests')");
    expect(columns.rows.map((row) => row.column_name)).not.toContain("public_key");
    expect(columns.rows.map((row) => row.column_name)).not.toContain("sealed_secret");
  });

  it("does not relay for a plain assistant token and lets the app list what it must open itself", async () => {
    const plain = (await createDeviceToken(database.pool, lia.id, "Outro assistente", "mcp")).token;
    const waiting = run(nextRelayJob({ ...routeInput(lia, "/api/app/connectors/relay", {}), request: new Request(`${BASE}/api/app/connectors/relay`, { signal: AbortSignal.timeout(300) }) }));
    const locked = await tool(plain, "get_meeting", { id: meetingId });
    expect(locked.data).toMatchObject({ title: "Reunião cifrada", locked: true });
    expect((await waiting).status).toBe(204);
    const appList = await tool(appToken, "list_meetings", { query: "ipe" });
    expect((appList.data.lockedCandidates as { id: string; locked: boolean }[]).map((entry) => [entry.id, entry.locked])).toEqual([
      [meetingId, true],
      [otherMeetingId, true],
    ]);
    const appSearch = await tool(appToken, "search_transcripts", { query: "jabuticaba" });
    expect((appSearch.data.lockedCandidates as { meetingId: string }[]).map((entry) => entry.meetingId)).toEqual([meetingId, otherMeetingId]);
    expect(appSearch.data.results).toEqual([]);
  });

  it("hands the app the sealed summary with the heads only when it asks", async () => {
    const [plain] = await readSealedHeads(database.pool, [meetingId], lia.id);
    expect(Object.keys(plain!.fields).sort()).toEqual(["participants", "title"]);
    const [withSummary] = await readSealedHeads(database.pool, [meetingId], lia.id, false, true);
    expect(withSummary!.fields.summary).toMatch(/^e2e:v1:/);
    expect((await readSealedHeads(database.pool, [meetingId], caio.id, false, true)).length).toBe(0);
  });

  it("does not use the app approval for other assistants or people without end-to-end encryption", async () => {
    const browserKey = toBase64Url(sodium, sodium.randombytes_buf(32));
    clientId = signClientId({ name: "Claude", redirectUris: [CLAUDE_CALLBACK] }, oauthClientKey() as Buffer);
    const claude = await run(startConnectorRequest(routeInput(lia, "", {}, { authorization: authorization(CLAUDE_CALLBACK), browserKey })));
    expect(claude.status).toBe(400);
    clientId = signClientId({ name: "Pólen", redirectUris: [POLEN_CALLBACK] }, oauthClientKey() as Buffer);
    const withoutE2e = await run(startConnectorRequest(routeInput(caio, "", {}, { authorization: authorization(), browserKey })));
    expect(withoutE2e.status).toBe(400);
  });

  it("revoking the connector removes it and the token stops working", async () => {
    const tokenRow = await database.pool.query<{ token_id: string }>("SELECT token_id FROM connector_keys WHERE id = $1", [connectorId]);
    const revoked = await run(revokeAssistantToken({ request: new Request(`${BASE}/x`, { method: "DELETE" }), user: lia, pool: database.pool, params: { id: tokenRow.rows[0]!.token_id } }));
    expect(revoked.status).toBe(200);
    expect((await database.pool.query("SELECT 1 FROM connector_keys WHERE id = $1", [connectorId])).rows).toHaveLength(0);
    expect((await mcp(connectorToken, "tools/call", { name: "get_meeting", arguments: { id: meetingId } })).status).toBe(401);
  });
});
