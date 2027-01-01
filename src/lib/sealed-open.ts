import { concat, contentAad, fromBase64Url, lengthPrefixed, PUBLIC_IDENTITY_BYTES, SEALED_PREFIX, signedMessage, uint32, verifyAccountKey, type SodiumApi } from "./web-seal";
import { sameBytes } from "./browser-link";

export type KeyKind = "owner" | "summary" | "transcript";
export type SealedWrap = { kind: string; keyVersion: number; wrap: string };
export type SealedTeamWrap = { kind: string; folderId: string; teamKeyVersion: number; wrap: string };
export type SealedBlock = { minute: number; sealed: string };
export type SealedMeeting = { id: string; changedAt?: string; fields: Record<string, string>; wraps: SealedWrap[]; teamWraps: SealedTeamWrap[]; blocks?: SealedBlock[] | null };
export type SealedHead = { id: string; changedAt?: string; fields: Record<string, string>; wrap?: { keyVersion: number; wrap: string } | null; teamWrap?: { folderId: string; teamKeyVersion: number; wrap: string } | null };

export type Signer = { email: string; keyVersion: number; publicIdentity: string; accountSignature: string };
export type TeamKeyInfo = { version: number; publicKey: string; certificate: string; creator: Signer };
export type MyRelease = { version: number; userKeyVersion: number; wrap: string; signature: string; releaser: Signer };
export type TeamForKeys = { folderId: string; name?: string; keys: TeamKeyInfo[]; myReleases: MyRelease[] };

export type Holder = { email: string; keyVersion: number; secret: Uint8Array };

export type OpenedParticipant = { name: string; email: string | null };
export type OpenedItem = { text: string; mine: boolean };
export type OpenedSection = { title: string; items: OpenedItem[] };
export type OpenedSummary = { summary: string; sections: OpenedSection[] };
export type OpenedTask = { id: string; text: string; owner: string | null; mine: boolean; done: boolean };
export type OpenedLine = { speaker: number; text: string; startMs: number; endMs: number };

export type OpenedMeeting = {
  id: string;
  title: string | null;
  participants: OpenedParticipant[];
  summary: OpenedSummary | null;
  tasks: OpenedTask[];
  speakers: Record<string, string>;
  ownerNotes: string | null;
  lines: OpenedLine[] | null;
  silent: boolean;
  broken: string[];
};

export type MeetingOutcome = { state: "open"; meeting: OpenedMeeting } | { state: "team-waiting" } | { state: "locked" };

const BOX_KEY_BYTES = 32;
const NONCE_BYTES = 24;
const TAG_BYTES = 16;
const TEAM_KEY_PURPOSE = "team-key";
const TEAM_RELEASE_PURPOSE = "team-release";
const MAX_TEXT_CHARS = 200_000;
const FIELD_KINDS: Record<string, KeyKind> = { title: "summary", participants: "summary", summary: "summary", tasks: "summary", speakers: "transcript", ownerNotes: "owner" };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export class MeetingKeys {
  private readonly keys = new Map<KeyKind, Uint8Array>();

  constructor(
    private readonly sodium: SodiumApi,
    readonly scope: string,
  ) {}

  add(kind: KeyKind, key: Uint8Array): void {
    if (!this.keys.has(kind)) this.keys.set(kind, key);
  }

  holds(kind: KeyKind): boolean {
    return this.keys.has(kind);
  }

  get empty(): boolean {
    return this.keys.size === 0;
  }

  openText(kind: KeyKind, field: string, sealed: string): string {
    const key = this.keys.get(kind);
    if (!key) throw new Error("missing key");
    if (!sealed.startsWith(SEALED_PREFIX)) throw new Error("not sealed");
    const body = fromBase64Url(this.sodium, sealed.slice(SEALED_PREFIX.length));
    if (body.byteLength < NONCE_BYTES + TAG_BYTES) throw new Error("malformed");
    const plain = this.sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, body.subarray(NONCE_BYTES), contentAad(this.scope, field), body.subarray(0, NONCE_BYTES), key);
    return decoder.decode(plain);
  }

  forget(): void {
    for (const key of this.keys.values()) this.sodium.memzero(key);
    this.keys.clear();
  }
}

function keyKind(value: string): KeyKind | null {
  return value === "owner" || value === "summary" || value === "transcript" ? value : null;
}

function boxPair(sodium: SodiumApi, secret: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array } {
  const secretKey = secret.subarray(0, BOX_KEY_BYTES);
  return { publicKey: sodium.crypto_scalarmult_base(secretKey), secretKey };
}

function unseal(sodium: SodiumApi, pair: { publicKey: Uint8Array; secretKey: Uint8Array }, wrap: string): Uint8Array | null {
  try {
    return sodium.crypto_box_seal_open(fromBase64Url(sodium, wrap), pair.publicKey, pair.secretKey);
  } catch {
    return null;
  }
}

function verified(sodium: SodiumApi, signer: Signer): Uint8Array | null {
  const key = { email: signer.email, version: signer.keyVersion, publicIdentity: signer.publicIdentity, accountSignature: signer.accountSignature, endorsement: null };
  if (!verifyAccountKey(sodium, key)) return null;
  const identity = fromBase64Url(sodium, signer.publicIdentity);
  return identity.byteLength === PUBLIC_IDENTITY_BYTES ? identity : null;
}

function verifies(sodium: SodiumApi, identity: Uint8Array, purpose: string, statement: Uint8Array, signature: string): boolean {
  try {
    const bytes = fromBase64Url(sodium, signature);
    return bytes.byteLength === 64 && sodium.crypto_sign_verify_detached(bytes, signedMessage(purpose, statement), identity.subarray(BOX_KEY_BYTES));
  } catch {
    return false;
  }
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", concat([data])));
}

function keyStatement(teamId: string, version: number, publicKey: Uint8Array): Uint8Array {
  return concat([lengthPrefixed(encoder.encode(teamId)), uint32(version), publicKey]);
}

export async function openTeamKey(sodium: SodiumApi, team: TeamForKeys, version: number, holder: Holder): Promise<{ publicKey: Uint8Array; secretKey: Uint8Array } | null> {
  const info = team.keys.find((key) => key.version === version);
  const release = team.myReleases.find((item) => item.version === version && item.userKeyVersion === holder.keyVersion);
  if (!info || !release) return null;
  const publicKey = fromBase64Url(sodium, info.publicKey);
  if (publicKey.byteLength !== BOX_KEY_BYTES) return null;
  const creator = verified(sodium, info.creator);
  const releaser = verified(sodium, release.releaser);
  if (!creator || !releaser) return null;
  const statement = keyStatement(team.folderId, version, publicKey);
  if (!verifies(sodium, creator, TEAM_KEY_PURPOSE, statement, info.certificate)) return null;
  const mine = boxPair(sodium, holder.secret);
  const signing = sodium.crypto_sign_seed_keypair(holder.secret.subarray(BOX_KEY_BYTES));
  const myIdentity = concat([mine.publicKey, signing.publicKey]);
  sodium.memzero(signing.privateKey);
  const wrapBytes = fromBase64Url(sodium, release.wrap);
  const releaseStatement = concat([statement, lengthPrefixed(encoder.encode(holder.email.trim().toLowerCase())), uint32(holder.keyVersion), myIdentity, await sha256(wrapBytes)]);
  if (!verifies(sodium, releaser, TEAM_RELEASE_PURPOSE, releaseStatement, release.signature)) return null;
  const secretKey = unseal(sodium, mine, release.wrap);
  if (!secretKey || secretKey.byteLength !== BOX_KEY_BYTES) return null;
  if (!sameBytes(sodium.crypto_scalarmult_base(secretKey), publicKey)) {
    sodium.memzero(secretKey);
    return null;
  }
  return { publicKey, secretKey };
}

export class TeamKeyRing {
  private readonly opened = new Map<string, { publicKey: Uint8Array; secretKey: Uint8Array } | null>();

  constructor(
    private readonly sodium: SodiumApi,
    private teams: TeamForKeys[],
    private readonly holder: Holder,
  ) {}

  update(teams: TeamForKeys[]): void {
    this.teams = teams;
    for (const [slot, pair] of this.opened) if (!pair) this.opened.delete(slot);
  }

  waitsFor(folderId: string): boolean {
    const team = this.teams.find((item) => item.folderId === folderId);
    if (!team || team.keys.length === 0) return false;
    const latest = Math.max(...team.keys.map((key) => key.version));
    return !team.myReleases.some((release) => release.version === latest && release.userKeyVersion === this.holder.keyVersion);
  }

  async meetingKey(wrap: { folderId: string; teamKeyVersion: number; wrap: string }): Promise<Uint8Array | null> {
    const slot = `${wrap.folderId}:${wrap.teamKeyVersion}`;
    if (!this.opened.has(slot)) {
      const team = this.teams.find((item) => item.folderId === wrap.folderId);
      this.opened.set(slot, team ? await openTeamKey(this.sodium, team, wrap.teamKeyVersion, this.holder) : null);
    }
    const pair = this.opened.get(slot);
    if (!pair) return null;
    const key = unseal(this.sodium, pair, wrap.wrap);
    return key && key.byteLength === 32 ? key : null;
  }

  forget(): void {
    for (const pair of this.opened.values()) if (pair) this.sodium.memzero(pair.secretKey);
    this.opened.clear();
  }
}

function ownKey(sodium: SodiumApi, holder: Holder, wrap: string): Uint8Array | null {
  const key = unseal(sodium, boxPair(sodium, holder.secret), wrap);
  return key && key.byteLength === 32 ? key : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.slice(0, MAX_TEXT_CHARS) : "";
}

function parsed(raw: string | null, field: string, broken: string[]): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    broken.push(field);
    return null;
  }
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function readSummary(value: unknown): OpenedSummary | null {
  if (value === null) return null;
  const note = record(value);
  const sections = list(note.sections).map((section) => {
    const entry = record(section);
    return { title: text(entry.title), items: list(entry.items).map((item) => ({ text: text(record(item).text), mine: record(item).mine === true })).filter((item) => item.text.trim()) };
  });
  return { summary: text(note.summary), sections: sections.filter((section) => section.title.trim() || section.items.length > 0) };
}

export function readParticipants(value: unknown): OpenedParticipant[] {
  return list(value)
    .map((item) => ({ name: text(record(item).name), email: typeof record(item).email === "string" ? text(record(item).email) : null }))
    .filter((person) => person.name.trim() || person.email);
}

export function readTasks(value: unknown): OpenedTask[] {
  return list(value)
    .map((item) => {
      const task = record(item);
      return { id: text(task.id), text: text(task.text), owner: typeof task.owner === "string" && task.owner.trim() ? text(task.owner) : null, mine: task.mine === true, done: task.done === true };
    })
    .filter((task) => task.id && task.text.trim());
}

export function readSpeakers(value: unknown): Record<string, string> {
  const names: Record<string, string> = {};
  for (const [speaker, name] of Object.entries(record(value))) if (/^\d{1,4}$/.test(speaker) && typeof name === "string" && name.trim()) names[speaker] = text(name);
  return names;
}

function readLines(value: unknown): OpenedLine[] {
  return list(value)
    .map((item) => {
      const line = record(item);
      return { speaker: Number.isInteger(line.speaker) ? Number(line.speaker) : 0, text: text(line.text), startMs: Number.isFinite(line.startMs) ? Number(line.startMs) : 0, endMs: Number.isFinite(line.endMs) ? Number(line.endMs) : 0 };
    })
    .filter((line) => line.text.trim());
}

function openField(keys: MeetingKeys, fields: Record<string, string>, field: string, broken: string[]): string | null {
  const sealed = fields[field];
  const kind = FIELD_KINDS[field];
  if (!sealed || !kind || !keys.holds(kind)) return null;
  try {
    return keys.openText(kind, field, sealed);
  } catch {
    broken.push(field);
    return null;
  }
}

export async function meetingKeys(sodium: SodiumApi, input: { id: string; wraps: SealedWrap[]; teamWraps: SealedTeamWrap[] }, holder: Holder, ring: TeamKeyRing | null): Promise<MeetingKeys> {
  const keys = new MeetingKeys(sodium, input.id.toLowerCase());
  for (const wrap of input.wraps) {
    const kind = keyKind(wrap.kind);
    if (!kind || keys.holds(kind)) continue;
    const key = ownKey(sodium, holder, wrap.wrap);
    if (key) keys.add(kind, key);
  }
  if (ring) {
    for (const wrap of input.teamWraps) {
      const kind = keyKind(wrap.kind);
      if (!kind || kind === "owner" || keys.holds(kind)) continue;
      const key = await ring.meetingKey(wrap);
      if (key) keys.add(kind, key);
    }
  }
  return keys;
}

export async function openMeeting(sodium: SodiumApi, meeting: SealedMeeting, holder: Holder, ring: TeamKeyRing | null): Promise<MeetingOutcome> {
  const keys = await meetingKeys(sodium, meeting, holder, ring);
  try {
    if (keys.empty) return meeting.teamWraps.length > 0 ? { state: "team-waiting" } : { state: "locked" };
    const broken: string[] = [];
    const field = (name: string) => openField(keys, meeting.fields, name, broken);
    let lines: OpenedLine[] | null = null;
    if (meeting.blocks && keys.holds("transcript")) {
      lines = [];
      for (const block of [...meeting.blocks].sort((left, right) => left.minute - right.minute)) {
        const name = `transcript/${block.minute}`;
        try {
          lines.push(...readLines(JSON.parse(keys.openText("transcript", name, block.sealed)) as unknown).sort((left, right) => left.startMs - right.startMs));
        } catch {
          broken.push(name);
        }
      }
    }
    return {
      state: "open",
      meeting: {
        id: meeting.id,
        title: field("title"),
        participants: readParticipants(parsed(field("participants"), "participants", broken)),
        summary: readSummary(parsed(field("summary"), "summary", broken)),
        tasks: readTasks(parsed(field("tasks"), "tasks", broken)),
        speakers: readSpeakers(parsed(field("speakers"), "speakers", broken)),
        ownerNotes: field("ownerNotes"),
        lines,
        silent: lines?.length === 0 && (meeting.blocks ?? []).length > 0 && !broken.some((name) => name.startsWith("transcript/")),
        broken,
      },
    };
  } finally {
    keys.forget();
  }
}

function headKeys(sodium: SodiumApi, head: SealedHead, holder: Holder, ring: TeamKeyRing | null): Promise<MeetingKeys> {
  const wraps = head.wrap ? [{ kind: "summary", keyVersion: head.wrap.keyVersion, wrap: head.wrap.wrap }] : [];
  const teamWraps = head.teamWrap ? [{ kind: "summary", ...head.teamWrap }] : [];
  return meetingKeys(sodium, { id: head.id, wraps, teamWraps }, holder, ring);
}

export async function openHeadTitle(sodium: SodiumApi, head: SealedHead, holder: Holder, ring: TeamKeyRing | null): Promise<string | null> {
  const keys = await headKeys(sodium, head, holder, ring);
  try {
    const title = openField(keys, head.fields, "title", []);
    return title?.trim() ? title.trim() : null;
  } finally {
    keys.forget();
  }
}

export type SealedPreview = { title: string | null; participants: OpenedParticipant[]; summary: OpenedSummary | null; tasks: OpenedTask[] };

export async function openHeadPreview(sodium: SodiumApi, head: SealedHead, holder: Holder, ring: TeamKeyRing | null): Promise<SealedPreview | null> {
  const keys = await headKeys(sodium, head, holder, ring);
  try {
    if (keys.empty) return null;
    const broken: string[] = [];
    const field = (name: string) => openField(keys, head.fields, name, broken);
    return {
      title: field("title")?.trim() || null,
      participants: readParticipants(parsed(field("participants"), "participants", broken)),
      summary: readSummary(parsed(field("summary"), "summary", broken)),
      tasks: readTasks(parsed(field("tasks"), "tasks", broken)),
    };
  } finally {
    keys.forget();
  }
}
