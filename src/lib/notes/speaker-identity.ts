import { aliasKey } from "../../../scripts/lib/alias-key.mjs";
import { normalizeEmail } from "../identity";

export { aliasKey };

export type SpeakerOrigin = "manual" | "recorder" | "meet" | "calendar" | "ai";
export type UserMatch = "email" | "name";
export type DirectoryUser = { id: string; name: string; email: string; aliases?: string[] };
export type KnownPerson = { name: string; email: string };

export type SpeakerClaim = {
  speaker: string;
  origin: SpeakerOrigin;
  email?: string | null;
  userId?: string | null;
  originalLabel?: string | null;
  meetParticipantId?: string | null;
};

export type SpeakerIdentity = {
  speaker: string;
  originalLabel: string | null;
  userId: string | null;
  email: string | null;
  origin: SpeakerOrigin;
  userMatch: UserMatch | null;
  meetParticipantId: string | null;
};

export type StoredIdentity = { origin: SpeakerOrigin; confirmedAt: Date | null };

const ORIGIN_RANK: Record<SpeakerOrigin, number> = { manual: 5, recorder: 4, meet: 3, calendar: 2, ai: 1 };
const NAME_PART_MIN_CHARS = 3;
const NAME_CONNECTORS = new Set(["de", "da", "do", "das", "dos", "e"]);

export function plainPersonName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isFullName(plain: string): boolean {
  return plain.split(" ").length >= 2;
}

function nameParts(name: string): string[] {
  return aliasKey(name)
    .split(" ")
    .filter((part) => part.length >= NAME_PART_MIN_CHARS && !NAME_CONNECTORS.has(part));
}

function onlyOne(users: DirectoryUser[]): DirectoryUser | null {
  const distinct = new Map(users.map((user) => [user.id, user]));
  return distinct.size === 1 ? [...distinct.values()][0]! : null;
}

function matchByAlias(name: string, users: DirectoryUser[]): DirectoryUser | null {
  const key = aliasKey(name);
  if (!key) return null;
  return onlyOne(users.filter((user) => user.aliases?.includes(key)));
}

function matchByNamePart(name: string, users: DirectoryUser[]): DirectoryUser | null {
  const spoken = nameParts(name);
  if (spoken.length === 0) return null;
  return onlyOne(
    users.filter((user) => {
      const parts = new Set(nameParts(user.name));
      return spoken.every((part) => parts.has(part));
    }),
  );
}

export function matchDirectoryUser(
  person: { name: string; email?: string | null },
  users: DirectoryUser[],
): { user: DirectoryUser; match: UserMatch } | null {
  const email = normalizeEmail(person.email ?? null);
  if (email) {
    const byEmail = users.find((user) => user.email.toLowerCase() === email);
    return byEmail ? { user: byEmail, match: "email" } : null;
  }
  const plain = plainPersonName(person.name);
  if (!plain) return null;
  if (isFullName(plain)) {
    const byName = users.filter((user) => plainPersonName(user.name) === plain);
    if (byName.length === 1) return { user: byName[0]!, match: "name" };
    if (byName.length > 1) return null;
  }
  const found = matchByAlias(person.name, users) ?? matchByNamePart(person.name, users);
  return found ? { user: found, match: "name" } : null;
}

export function emailFromKnownPeople(name: string, people: KnownPerson[]): string | null {
  const plain = plainPersonName(name);
  if (!plain) return null;
  const same = people.filter((person) => plainPersonName(person.name) === plain);
  if (same.length === 1) return normalizeEmail(same[0]!.email);
  return null;
}

export function resolveSpeakerIdentity(claim: SpeakerClaim, users: DirectoryUser[], people: KnownPerson[] = [], directory: KnownPerson[] = []): SpeakerIdentity {
  const claimedEmail = normalizeEmail(claim.email ?? null) ?? emailFromKnownPeople(claim.speaker, people);
  const picked = !claimedEmail && claim.userId ? users.find((user) => user.id === claim.userId) : undefined;
  const found = picked ? { user: picked, match: "name" as UserMatch } : matchDirectoryUser({ name: claim.speaker, email: claimedEmail }, users);
  const directoryEmail = claimedEmail || found ? null : emailFromKnownPeople(claim.speaker, directory);
  const directoryUser = directoryEmail ? users.find((user) => user.email.toLowerCase() === directoryEmail) : undefined;
  return {
    speaker: claim.speaker,
    originalLabel: claim.originalLabel ?? null,
    userId: found?.user.id ?? directoryUser?.id ?? null,
    email: claimedEmail ?? found?.user.email.toLowerCase() ?? directoryEmail,
    origin: claim.origin,
    userMatch: found?.match ?? (directoryEmail ? "name" : null),
    meetParticipantId: claim.meetParticipantId ?? null,
  };
}

export function outranks(incoming: SpeakerOrigin, stored: StoredIdentity | null): boolean {
  if (!stored) return true;
  if (stored.confirmedAt) return false;
  return ORIGIN_RANK[incoming] >= ORIGIN_RANK[stored.origin];
}
