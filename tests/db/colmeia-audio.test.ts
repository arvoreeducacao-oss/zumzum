import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { channelFingerprint, openChannelAudio, sealChannelAudio } from "@/lib/channel-seal";
import {
  channelKey,
  COLMEIA_AUDIO_HOURS,
  COLMEIA_AUDIO_USER_AGENT,
  COLMEIA_APP_AUDIO_OWNER_BYTES,
  colmeiaAudioDirectory,
  colmeiaAudioSettings,
  forgetChannelKey,
  keepAppSealedAudio,
  purgeColmeiaAudio,
  sendRequestedColmeiaAudio,
  type KeptFile,
} from "@/lib/colmeia-audio";
import { recordAudioRequest } from "@/lib/colmeia";
import { requestColmeiaAudio } from "@/lib/colmeia-audio-handlers";
import { newMeetingId } from "@/lib/ids";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

const HEARD = "fala-secreta-do-audio";
const CHANNEL_SECRET = Buffer.from(Array.from({ length: 32 }, (_, index) => (index * 7 + 3) & 255));
const CHANNEL_PUBLIC = "u1D_noKldM-_gg6X9g-5wUPsdBXPUU-M_Zjv9Z4FlhQ";
const KEY_ID = "0b6f2d5e-8f0c-4c0e-9d36-5a4d4a7f0c11";
const VAULT = "https://colmeia.exemplo.com/hooks/compliance/audio";
const BUCKET_URL = "https://cofre-bucket.s3.exemplo.com/audio";

type Call = { method: string; url: string; headers: Record<string, string>; body: Buffer };
type Reply = { status: number; body?: unknown };
type Script = { key?: Reply; start?: Reply[]; put?: number[]; complete?: Reply[] };

function fakeColmeia(script: Script = {}) {
  const calls: Call[] = [];
  const stored = new Map<string, Buffer>();
  const starts = [...(script.start ?? [])];
  const puts = [...(script.put ?? [])];
  const completes = [...(script.complete ?? [])];
  const reply = ({ status, body }: Reply) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([name, value]) => [name.toLowerCase(), value]));
    const body = init?.body === undefined ? Buffer.alloc(0) : Buffer.from(init.body as Buffer | string);
    calls.push({ method, url, headers, body });
    if (url === `${VAULT}/key`) return reply(script.key ?? { status: 200, body: { keyId: KEY_ID, publicKey: CHANNEL_PUBLIC, fingerprint: channelFingerprint(Buffer.from(CHANNEL_PUBLIC, "base64url")) } });
    if (url === `${VAULT}/uploads` && method === "POST") {
      const asked = JSON.parse(body.toString("utf8")) as { audioId: string; byteSize: number };
      const scripted = starts.shift();
      if (scripted) return reply(scripted);
      return reply({ status: 201, body: { audioId: asked.audioId, upload: { method: "PUT", url: `${BUCKET_URL}/${asked.audioId}.bin?X-Amz-Signature=abc`, headers: { "content-type": "application/octet-stream", "content-length": String(asked.byteSize) }, expiresAt: "2027-01-01T00:00:00.000Z" } } });
    }
    if (url.startsWith(BUCKET_URL) && method === "PUT") {
      const status = puts.shift() ?? 200;
      if (status === 200) stored.set(url.split("?")[0]!, body);
      return new Response(null, { status });
    }
    if (url.startsWith(`${VAULT}/uploads/`) && url.endsWith("/complete")) return reply(completes.shift() ?? { status: 200, body: { audioId: url.split("/").at(-2), status: "ready" } });
    return new Response(null, { status: 404 });
  });
  return { calls, stored, fetcher: fetcher as unknown as typeof fetch };
}

describe.skipIf(!hasTestDatabase)("ZumZum delivers the joined meeting audio to the Colmeia vault", () => {
  let database: TestDatabase;
  let dataDir = "";
  let ownerId = "";
  let env: Record<string, string> = {};
  const logged: string[] = [];

  function audio(label: string): Buffer {
    return Buffer.from(`${HEARD}:${label}:${"x".repeat(2048)}`);
  }

  async function meeting(): Promise<string> {
    const id = newMeetingId();
    await database.pool.query(
      `INSERT INTO meetings (id, owner_id, title, state, source, visibility, started_at, ended_at, seconds)
       VALUES ($1, $2, '1:1', 'ready', 'audio', 'private', now() - interval '40 minutes', now() - interval '10 minutes', 1800)`,
      [id, ownerId],
    );
    return id;
  }

  function sealedFile(meetingId: string, label = "joined"): KeptFile {
    const audioId = crypto.randomUUID();
    const sealed = sealChannelAudio(audio(label), audioId, { keyId: KEY_ID, publicKey: Buffer.from(CHANNEL_PUBLIC, "base64url") });
    return { meetingId, audioId, keyId: KEY_ID, envelope: sealed.envelope, mime: "audio/ogg", bytes: sealed.ciphertext.length, sha256: sealed.sha256, ciphertext: sealed.ciphertext };
  }

  async function filesOf(meetingId: string) {
    const found = await database.pool.query<{ audio_id: string; file_path: string; sent_at: Date | null; bytes: number; mime: string }>(
      "SELECT audio_id::text AS audio_id, file_path, sent_at, bytes, mime FROM colmeia_audio_files WHERE meeting_id = $1",
      [meetingId],
    );
    return found.rows;
  }

  async function requestState(meetingId: string): Promise<string | null> {
    const found = await database.pool.query<{ state: string }>("SELECT state FROM colmeia_audio_requests WHERE meeting_id = $1", [meetingId]);
    return found.rows[0]?.state ?? null;
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    ownerId = (await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira")).id;
    env = {
      AVEIA_COLMEIA: "on",
      COLMEIA_HOOK_URL: "https://colmeia.exemplo.com/hooks/conversations",
      COLMEIA_INBOUND_TOKEN: `colmeia-${randomBytes(24).toString("hex")}`,
      AVEIA_COLMEIA_AUDIO: "on",
      COLMEIA_VAULT_URL: VAULT,
      COLMEIA_VAULT_FINGERPRINT: channelFingerprint(Buffer.from(CHANNEL_PUBLIC, "base64url")),
    };
  });

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "zumzum-colmeia-audio-"));
    forgetChannelKey();
    logged.length = 0;
    const keep = (...parts: unknown[]) => logged.push(parts.map(String).join(" "));
    vi.spyOn(console, "log").mockImplementation(keep);
    vi.spyOn(console, "error").mockImplementation(keep);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    expect(logged.join("\n")).not.toContain(HEARD);
    expect(logged.join("\n")).not.toContain(env.COLMEIA_INBOUND_TOKEN);
    await rm(dataDir, { recursive: true, force: true });
  });

  afterAll(async () => {
    await database.drop();
  });

  it("stays off unless the switch, Colmeia, the vault address and the pinned fingerprint are there", () => {
    expect(colmeiaAudioSettings(env)).toMatchObject({ vaultUrl: VAULT, token: env.COLMEIA_INBOUND_TOKEN, fingerprint: env.COLMEIA_VAULT_FINGERPRINT });
    expect(colmeiaAudioSettings({ ...env, COLMEIA_VAULT_URL: `${VAULT}/` })?.vaultUrl).toBe(VAULT);
    expect(colmeiaAudioSettings({})).toBeNull();
    expect(colmeiaAudioSettings({ ...env, AVEIA_COLMEIA_AUDIO: "off" })).toBeNull();
    expect(colmeiaAudioSettings({ ...env, AVEIA_COLMEIA: "off" })).toBeNull();
    expect(colmeiaAudioSettings({ ...env, COLMEIA_VAULT_URL: "http://colmeia.exemplo.com/hooks/compliance/audio" })).toBeNull();
    expect(colmeiaAudioSettings({ ...env, COLMEIA_VAULT_URL: "https://user:pass@colmeia.exemplo.com/x" })).toBeNull();
    expect(colmeiaAudioSettings({ ...env, COLMEIA_VAULT_FINGERPRINT: "" })).toBeNull();
    expect(colmeiaAudioSettings({ ...env, COLMEIA_VAULT_FINGERPRINT: "ab12-cd34" })).toBeNull();
    expect(colmeiaAudioSettings({ ...env, NODE_ENV: "production" })).toBeNull();
    expect(colmeiaAudioSettings({ ...env, NODE_ENV: "production", COLMEIA_AUDIO_BUCKET: "cofre-bucket" })?.bucket).toBe("cofre-bucket");
  });

  it("reads the channel key with the token and its own user agent, and refuses a key whose fingerprint changed", async () => {
    const settings = colmeiaAudioSettings({ ...env, COLMEIA_ACCESS_CLIENT_ID: "access-id", COLMEIA_ACCESS_CLIENT_SECRET: "access-secret" })!;
    const colmeia = fakeColmeia();
    const key = await channelKey(settings, { fetcher: colmeia.fetcher });
    expect(key?.keyId).toBe(KEY_ID);
    expect(colmeia.calls[0]!.headers).toMatchObject({ authorization: `Bearer ${env.COLMEIA_INBOUND_TOKEN}`, "user-agent": COLMEIA_AUDIO_USER_AGENT, "cf-access-client-id": "access-id", "cf-access-client-secret": "access-secret" });
    await channelKey(settings, { fetcher: colmeia.fetcher });
    expect(colmeia.calls).toHaveLength(1);

    forgetChannelKey();
    const swapped = fakeColmeia({ key: { status: 200, body: { keyId: KEY_ID, publicKey: Buffer.alloc(32, 7).toString("base64url") } } });
    expect(await channelKey(settings, { fetcher: swapped.fetcher })).toBeNull();
    expect(logged.join("\n")).toContain("fingerprint changed");

    expect(await channelKey(settings, { fetcher: fakeColmeia({ key: { status: 404, body: { error: "no_channel_key" } } }).fetcher })).toBeNull();
  });

  it("delivers a requested audio in three steps and deletes the kept copy", async () => {
    const id = await meeting();
    const file = sealedFile(id);
    expect(await keepAppSealedAudio(database.pool, file, dataDir, { env })).toBe("kept");
    expect(await keepAppSealedAudio(database.pool, file, dataDir, { env })).toBe("duplicate");
    const [row] = await filesOf(id);
    expect(Buffer.from(await readFile(row!.file_path)).includes(Buffer.from(HEARD))).toBe(false);

    const colmeia = fakeColmeia();
    expect(await sendRequestedColmeiaAudio(database.pool, { env, fetcher: colmeia.fetcher })).toBe(0);
    await recordAudioRequest(database.pool, id);
    expect(await sendRequestedColmeiaAudio(database.pool, { env, fetcher: colmeia.fetcher })).toBe(1);

    const [start, put, complete] = colmeia.calls;
    expect(start!.method).toBe("POST");
    expect(start!.headers).toMatchObject({ authorization: `Bearer ${env.COLMEIA_INBOUND_TOKEN}`, "user-agent": COLMEIA_AUDIO_USER_AGENT, "content-type": "application/json" });
    expect(JSON.parse(start!.body.toString("utf8"))).toEqual({ source: "zumzum", externalId: id, audioId: file.audioId, keyId: KEY_ID, envelope: file.envelope, byteSize: file.bytes, sha256: file.sha256, contentType: "audio/ogg" });
    expect(put!.method).toBe("PUT");
    expect(put!.headers.authorization).toBeUndefined();
    expect(put!.headers["content-type"]).toBe("application/octet-stream");
    expect(createHash("sha256").update(put!.body).digest("hex")).toBe(file.sha256);
    expect(openChannelAudio(put!.body, file.envelope, file.audioId, KEY_ID, CHANNEL_SECRET).toString("utf8")).toContain(`${HEARD}:joined`);
    expect(complete!.url).toBe(`${VAULT}/uploads/${file.audioId}/complete`);
    expect(complete!.body.toString("utf8")).toBe("{}");

    expect(await requestState(id)).toBe("sent");
    expect((await filesOf(id))[0]!.sent_at).not.toBeNull();
    await expect(readFile(row!.file_path)).rejects.toThrow();
  });

  it("waits for the app to send the audio when the request comes first", async () => {
    const id = await meeting();
    await recordAudioRequest(database.pool, id);
    const colmeia = fakeColmeia();
    expect(await sendRequestedColmeiaAudio(database.pool, { env, fetcher: colmeia.fetcher })).toBe(0);
    expect(await requestState(id)).toBe("requested");
    await keepAppSealedAudio(database.pool, sealedFile(id), dataDir, { env });
    expect(await sendRequestedColmeiaAudio(database.pool, { env, fetcher: colmeia.fetcher })).toBe(1);
    expect(await requestState(id)).toBe("sent");
  });

  it.each([
    ["not_kept", 409],
    ["unknown_meeting", 404],
    ["wrong_key", 409],
    ["audio_id_taken", 409],
  ])("drops the audio when the vault answers %s", async (error, status) => {
    const id = await meeting();
    await keepAppSealedAudio(database.pool, sealedFile(id), dataDir, { env });
    const [row] = await filesOf(id);
    await recordAudioRequest(database.pool, id);
    await sendRequestedColmeiaAudio(database.pool, { env, fetcher: fakeColmeia({ start: [{ status, body: { error } }] }).fetcher });
    expect(await requestState(id)).toBe("gone");
    expect(await filesOf(id)).toEqual([]);
    await expect(readFile(row!.file_path)).rejects.toThrow();
  });

  it("counts an audio the vault already has as sent", async () => {
    const id = await meeting();
    await keepAppSealedAudio(database.pool, sealedFile(id), dataDir, { env });
    await recordAudioRequest(database.pool, id);
    await sendRequestedColmeiaAudio(database.pool, { env, fetcher: fakeColmeia({ start: [{ status: 409, body: { error: "already_uploaded" } }] }).fetcher });
    expect(await requestState(id)).toBe("sent");
  });

  it("tries again later when the key is missing, the upload fails or the vault finds a different object", async () => {
    for (const script of [{ start: [{ status: 404, body: { error: "no_channel_key" } }] }, { put: [403] }, { complete: [{ status: 409, body: { error: "checksum_mismatch" } }] }, { start: [{ status: 201, body: { upload: { method: "PUT", url: "http://cofre.exemplo.com/x" } } }] }] as Script[]) {
      const id = await meeting();
      await keepAppSealedAudio(database.pool, sealedFile(id), dataDir, { env });
      await recordAudioRequest(database.pool, id);
      const colmeia = fakeColmeia(script);
      await sendRequestedColmeiaAudio(database.pool, { env, fetcher: colmeia.fetcher });
      expect(await requestState(id)).toBe("failed");
      expect(await filesOf(id)).toHaveLength(1);
      expect(colmeia.calls.some((call) => call.url.startsWith("http://"))).toBe(false);
      await database.pool.query("UPDATE colmeia_audio_requests SET updated_at = now() - interval '1 hour' WHERE meeting_id = $1", [id]);
      await sendRequestedColmeiaAudio(database.pool, { env, fetcher: fakeColmeia().fetcher });
      expect(await requestState(id)).toBe("sent");
    }
  });

  it("keeps the audio in the bucket, off the data folder, and deletes it there", async () => {
    const objects = new Map<string, { body: Uint8Array; modified: Date }>();
    const fake = {
      send: vi.fn(async (command: { input: Record<string, unknown> }) => {
        const input = command.input;
        const name = command.constructor.name;
        if (name === "PutObjectCommand") {
          objects.set(`${input.Bucket}/${input.Key}`, { body: input.Body as Uint8Array, modified: new Date() });
          return {};
        }
        if (name === "GetObjectCommand") {
          const found = objects.get(`${input.Bucket}/${input.Key}`);
          if (!found) throw Object.assign(new Error("missing"), { name: "NoSuchKey" });
          return { Body: { transformToByteArray: async () => found.body } };
        }
        if (name === "DeleteObjectsCommand") {
          for (const item of (input.Delete as { Objects: { Key: string }[] }).Objects) objects.delete(`${input.Bucket}/${item.Key}`);
          return {};
        }
        if (name === "ListObjectsV2Command") {
          const contents = [...objects.entries()].filter(([key]) => key.startsWith(`${input.Bucket}/`)).map(([key, value]) => ({ Key: key.slice(String(input.Bucket).length + 1), LastModified: value.modified }));
          return { Contents: contents };
        }
        throw new Error(`unexpected ${name}`);
      }),
    };
    const holder = globalThis as { aveiaColmeiaAudioS3?: unknown };
    holder.aveiaColmeiaAudioS3 = fake;
    try {
      const bucketEnv = { ...env, COLMEIA_AUDIO_BUCKET: "cofre-bucket" };
      const id = await meeting();
      const file = sealedFile(id);
      expect(await keepAppSealedAudio(database.pool, file, dataDir, { env: bucketEnv })).toBe("kept");
      expect(await readdir(colmeiaAudioDirectory(dataDir)).catch(() => [])).toEqual([]);
      expect((await filesOf(id))[0]!.file_path).toBe(`s3://cofre-bucket/enxame-audio/${id}/${file.audioId}.bin`);

      await recordAudioRequest(database.pool, id);
      const colmeia = fakeColmeia();
      await sendRequestedColmeiaAudio(database.pool, { env: bucketEnv, fetcher: colmeia.fetcher });
      expect(colmeia.stored.size).toBe(1);
      expect(objects.size).toBe(0);

      const orphan = `cofre-bucket/enxame-audio/${id}/orphan.bin`;
      objects.set(orphan, { body: new Uint8Array(3), modified: new Date(Date.now() - (COLMEIA_AUDIO_HOURS + 1) * 3600 * 1000) });
      await purgeColmeiaAudio(database.pool, dataDir, { env: bucketEnv });
      expect(objects.size).toBe(0);
      expect(await filesOf(id)).toEqual([]);
    } finally {
      delete holder.aveiaColmeiaAudioS3;
    }
  });

  it("lets Colmeia ask for the audio of a delivered meeting with its token", async () => {
    const ask = (id: string, token: string, askEnv: Record<string, string> = env) =>
      requestColmeiaAudio(new Request(`https://zumzum.exemplo.com/api/colmeia/meetings/${id}/audio`, { method: "POST", headers: { authorization: `Bearer ${token}` } }), id, database.pool, askEnv);
    const token = env.COLMEIA_INBOUND_TOKEN!;
    const id = await meeting();
    expect((await ask(id, token, { ...env, AVEIA_COLMEIA_AUDIO: "off" })).status).toBe(404);
    expect((await ask(id, `${token}x`)).status).toBe(401);
    expect((await ask("../x", token)).status).toBe(404);
    expect((await ask(id, token)).status).toBe(404);
    await database.pool.query("INSERT INTO colmeia_deliveries (meeting_id, state, attempts) VALUES ($1, 'sent', 1)", [id]);
    expect((await ask(id, token)).status).toBe(410);
    await keepAppSealedAudio(database.pool, sealedFile(id), dataDir, { env });
    expect((await ask(id, token)).status).toBe(202);
    expect(await requestState(id)).toBe("requested");
  });

  it("deletes audio after three days, from trashed meetings and from refused deliveries, and retires the old parts", async () => {
    const now = new Date();
    const old = await meeting();
    await keepAppSealedAudio(database.pool, sealedFile(old), dataDir, { env, now: new Date(now.getTime() - (COLMEIA_AUDIO_HOURS + 1) * 3600 * 1000) });
    await database.pool.query("INSERT INTO colmeia_audio_requests (meeting_id, requested_at) VALUES ($1, $2)", [old, new Date(now.getTime() - (COLMEIA_AUDIO_HOURS + 1) * 3600 * 1000)]);
    const fresh = await meeting();
    await keepAppSealedAudio(database.pool, sealedFile(fresh), dataDir, { env, now });
    const trashed = await meeting();
    await keepAppSealedAudio(database.pool, sealedFile(trashed), dataDir, { env, now });
    await database.pool.query("UPDATE meetings SET deleted_at = now() WHERE id = $1", [trashed]);
    const skipped = await meeting();
    await keepAppSealedAudio(database.pool, sealedFile(skipped), dataDir, { env, now });
    await database.pool.query("INSERT INTO colmeia_deliveries (meeting_id, state, attempts) VALUES ($1, 'skipped', 1)", [skipped]);
    const oldFile = (await filesOf(old))[0]!.file_path;
    await database.pool.query(
      `INSERT INTO colmeia_audio_parts (meeting_id, source, pass, at, mime, bytes, sha256, signature, file_path, received_at)
       VALUES ($1, 'mic', 'chunk', 1, 'audio/wav', 3, $2, 'x', $3, now())`,
      [fresh, "a".repeat(64), path.join(dataDir, "retired.sealed")],
    );

    expect(await purgeColmeiaAudio(database.pool, dataDir, { now })).toBe(3);
    expect(await filesOf(old)).toEqual([]);
    expect(await filesOf(trashed)).toEqual([]);
    expect(await filesOf(skipped)).toEqual([]);
    expect(await filesOf(fresh)).toHaveLength(1);
    await expect(readFile(oldFile)).rejects.toThrow();
    expect((await database.pool.query("SELECT 1 FROM colmeia_audio_parts")).rowCount).toBe(0);
    expect(await requestState(old)).toBe("gone");
  });

  describe("audio the app joined and sealed itself", () => {
    const previousEnv = { ...process.env };
    let token = "";

    async function upload(id: string, file: KeptFile, overrides: Record<string, string> = {}, body: Uint8Array = file.ciphertext): Promise<Response> {
      const { POST } = await import("@/app/api/app/meetings/[id]/colmeia-audio/route");
      const query = new URLSearchParams({ audioId: file.audioId, keyId: file.keyId, envelope: file.envelope, bytes: String(file.bytes), sha256: file.sha256, mime: "audio/ogg; codecs=opus", ...overrides });
      return POST(
        new Request(`http://zumzum.test/api/app/meetings/${id}/colmeia-audio?${query}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" }, body: Buffer.from(body) }),
        { params: Promise.resolve({ id }) },
      );
    }

    async function audioKey(): Promise<Record<string, string | null>> {
      const { GET } = await import("@/app/api/app/colmeia/audio-key/route");
      return (await GET(new Request("http://zumzum.test/api/app/colmeia/audio-key", { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({}) })).json();
    }

    beforeAll(async () => {
      (globalThis as { aveiaPool?: unknown }).aveiaPool = database.pool;
      process.env.DATABASE_URL = database.url;
      process.env.ALLOWED_DOMAINS = "exemplo.com";
      token = (await createDeviceToken(database.pool, ownerId, "Mac da Lia", "app")).token;
    });

    afterAll(() => {
      delete (globalThis as { aveiaPool?: unknown }).aveiaPool;
      process.env = previousEnv;
    });

    it("gives the app the channel key only while the switch is on, and refuses audio while off", async () => {
      process.env.DATA_DIR = dataDir;
      for (const key of Object.keys(env)) delete process.env[key];
      expect(await audioKey()).toEqual({ keyId: null, publicKey: null, fingerprint: null });
      const id = await meeting();
      expect((await upload(id, sealedFile(id))).status).toBe(409);
      expect(await filesOf(id)).toEqual([]);
      Object.assign(process.env, env);
      vi.stubGlobal("fetch", fakeColmeia().fetcher);
      expect(await audioKey()).toEqual({ keyId: KEY_ID, publicKey: CHANNEL_PUBLIC, fingerprint: env.COLMEIA_VAULT_FINGERPRINT });
      vi.unstubAllGlobals();
    });

    it("keeps the sealed audio as it came after checking its size and checksum", async () => {
      process.env.DATA_DIR = dataDir;
      Object.assign(process.env, env);
      const id = await meeting();
      await database.pool.query("INSERT INTO meeting_e2e (meeting_id) VALUES ($1)", [id]);
      const file = sealedFile(id, "do-app");
      expect((await upload(id, file, { sha256: "b".repeat(64) })).status).toBe(400);
      expect((await upload(id, file, { bytes: String(file.bytes + 1) })).status).toBe(400);
      expect((await upload(id, file, { envelope: "curto" })).status).toBe(400);
      expect((await upload(id, file, { audioId: "not-a-uuid" })).status).toBe(400);
      expect((await upload(id, file, { mime: "text/plain" })).status).toBe(400);
      expect((await upload(id, file, { mime: "video/mp4" })).status).toBe(400);
      expect(await (await upload(id, file)).json()).toEqual({ status: "kept" });
      expect(await (await upload(id, file)).json()).toEqual({ status: "duplicate" });
      const [row] = await filesOf(id);
      expect(row!.mime).toBe("audio/ogg");
      expect(Buffer.from(await readFile(row!.file_path))).toEqual(Buffer.from(file.ciphertext));
      const other = await meeting();
      expect((await upload(other, { ...sealedFile(other), audioId: file.audioId })).status).toBe(409);
    });

    it("stops taking app audio once the owner holds the byte limit", async () => {
      process.env.DATA_DIR = dataDir;
      Object.assign(process.env, env);
      const full = await meeting();
      await database.pool.query(
        `INSERT INTO colmeia_audio_files (meeting_id, audio_id, key_id, envelope, mime, bytes, sha256, file_path, received_at)
         VALUES ($1, $2, $3, $4, 'audio/ogg', $5, $6, $7, now())`,
        [full, crypto.randomUUID(), KEY_ID, "A".repeat(107), COLMEIA_APP_AUDIO_OWNER_BYTES, "c".repeat(64), path.join(dataDir, "full.bin")],
      );
      const id = await meeting();
      expect((await upload(id, sealedFile(id))).status).toBe(413);
      await database.pool.query("DELETE FROM colmeia_audio_files WHERE meeting_id = $1", [full]);
    });
  });
});
