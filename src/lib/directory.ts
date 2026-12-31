import type { Db } from "./db";
import { cleanAvatarUrl, GoogleRefusal, type Fetcher } from "./calendar/google";
import { DIRECTORY_SCOPE } from "./calendar/settings";

export type DirectoryPerson = { email: string; name: string; photoUrl: string | null };

export type DirectoryAccess = { token: string; scopes: string[] };

type GoogleField = { value?: unknown; displayName?: unknown; url?: unknown; default?: unknown; metadata?: { primary?: unknown } };
type GooglePerson = { names?: GoogleField[]; emailAddresses?: GoogleField[]; photos?: GoogleField[] };
type GooglePage = { people?: GooglePerson[]; nextPageToken?: unknown };
type GlobalWithDirectory = typeof globalThis & { aveiaDirectorySync?: { running: boolean; freshUntil: number } };

const DIRECTORY_URL = "https://people.googleapis.com/v1/people:listDirectoryPeople";
const PAGE_SIZE = 1000;
const MAX_PAGES = 50;
const WRITE_BATCH = 500;
export const DIRECTORY_SYNC_EVERY_MS = 24 * 60 * 60 * 1000;

function primaryFirst(fields: GoogleField[] | undefined): GoogleField[] {
  if (!fields) return [];
  return [...fields].sort((a, b) => Number(b.metadata?.primary === true) - Number(a.metadata?.primary === true));
}

export function toDirectoryPerson(person: GooglePerson): DirectoryPerson | null {
  const email = primaryFirst(person.emailAddresses)
    .map((field) => (typeof field.value === "string" ? field.value.trim().toLowerCase() : ""))
    .find((value) => value.includes("@"));
  if (!email) return null;
  const name = primaryFirst(person.names)
    .map((field) => (typeof field.displayName === "string" ? field.displayName.trim() : ""))
    .find(Boolean);
  const photo = primaryFirst(person.photos).find((field) => field.default !== true);
  return { email, name: name ?? "", photoUrl: photo ? cleanAvatarUrl(photo.url) : null };
}

export async function listDirectoryPeople(accessToken: string, fetcher: Fetcher = fetch): Promise<DirectoryPerson[]> {
  const people: DirectoryPerson[] = [];
  let pageToken = "";
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = new URL(DIRECTORY_URL);
    url.searchParams.set("readMask", "names,emailAddresses,photos");
    url.searchParams.set("sources", "DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE");
    url.searchParams.set("pageSize", String(PAGE_SIZE));
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    let response: Response;
    try {
      response = await fetcher(url.toString(), { headers: { authorization: `Bearer ${accessToken}` } });
    } catch {
      throw new GoogleRefusal("unavailable", "directory-offline");
    }
    if (!response.ok) throw new GoogleRefusal("unavailable", `directory-http-${response.status}`);
    const said = (await response.json().catch(() => ({}))) as GooglePage;
    for (const person of said.people ?? []) {
      const found = toDirectoryPerson(person);
      if (found) people.push(found);
    }
    if (typeof said.nextPageToken !== "string" || said.nextPageToken === "") return people;
    pageToken = said.nextPageToken;
  }
  return people;
}

export async function saveDirectoryPeople(db: Db, people: DirectoryPerson[], syncedAt: Date): Promise<void> {
  const unique = [...new Map(people.map((person) => [person.email, person])).values()];
  for (let start = 0; start < unique.length; start += WRITE_BATCH) {
    const batch = unique.slice(start, start + WRITE_BATCH);
    await db.query(
      `INSERT INTO directory_people (email, name, photo_url, synced_at)
       SELECT email, name, photo_url, $4 FROM unnest($1::text[], $2::text[], $3::text[]) AS p(email, name, photo_url)
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, photo_url = EXCLUDED.photo_url, synced_at = EXCLUDED.synced_at`,
      [batch.map((person) => person.email), batch.map((person) => person.name), batch.map((person) => person.photoUrl), syncedAt],
    );
  }
  if (unique.length > 0) await db.query("DELETE FROM directory_people WHERE synced_at < $1", [syncedAt]);
}

export async function directorySyncedAt(db: Db): Promise<Date | null> {
  const result = await db.query<{ synced_at: Date | null }>("SELECT max(synced_at) AS synced_at FROM directory_people");
  return result.rows[0]?.synced_at ?? null;
}

function syncState(): { running: boolean; freshUntil: number } {
  const holder = globalThis as GlobalWithDirectory;
  if (!holder.aveiaDirectorySync) holder.aveiaDirectorySync = { running: false, freshUntil: 0 };
  return holder.aveiaDirectorySync;
}

export function forgetDirectorySync(): void {
  const state = syncState();
  state.running = false;
  state.freshUntil = 0;
}

export async function syncDirectoryIfStale(db: Db, access: DirectoryAccess, now: Date = new Date(), fetcher: Fetcher = fetch): Promise<boolean> {
  if (!access.scopes.includes(DIRECTORY_SCOPE)) return false;
  const state = syncState();
  if (state.running || now.getTime() < state.freshUntil) return false;
  state.running = true;
  try {
    const last = await directorySyncedAt(db);
    if (last && now.getTime() - last.getTime() < DIRECTORY_SYNC_EVERY_MS) {
      state.freshUntil = last.getTime() + DIRECTORY_SYNC_EVERY_MS;
      return false;
    }
    const people = await listDirectoryPeople(access.token, fetcher);
    await saveDirectoryPeople(db, people, now);
    state.freshUntil = now.getTime() + DIRECTORY_SYNC_EVERY_MS;
    return true;
  } catch (error) {
    console.error("[aveia] directory sync failed", error instanceof GoogleRefusal ? error.message : error);
    return false;
  } finally {
    state.running = false;
  }
}

export async function photosByEmail(db: Db, emails: (string | null | undefined)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(emails.map((email) => (email ?? "").trim().toLowerCase()).filter((email) => email.includes("@")))];
  const photos = new Map<string, string>();
  if (wanted.length === 0) return photos;
  const result = await db.query<{ email: string; photo_url: string; rank: number }>(
    `SELECT lower(email) AS email, avatar_url AS photo_url, 0 AS rank FROM users WHERE lower(email) = ANY($1::text[]) AND avatar_url IS NOT NULL
     UNION ALL
     SELECT email, photo_url, 1 AS rank FROM directory_people WHERE email = ANY($1::text[]) AND photo_url IS NOT NULL
     ORDER BY rank`,
    [wanted],
  );
  for (const row of result.rows) {
    if (!photos.has(row.email)) photos.set(row.email, row.photo_url);
  }
  return photos;
}
