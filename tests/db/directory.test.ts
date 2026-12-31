import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Fetcher } from "@/lib/calendar/google";
import { DIRECTORY_SCOPE } from "@/lib/calendar/settings";
import { forgetDirectorySync, photosByEmail, saveDirectoryPeople, syncDirectoryIfStale } from "@/lib/directory";
import { setAvatar } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

const NOW = new Date("2026-11-20T15:00:00Z");
const CAIO_PHOTO = "https://lh3.googleusercontent.com/a/caio";
const BRUNA_PHOTO = "https://lh3.googleusercontent.com/a/bruna";

function directory(people: { email: string; name: string; photo?: string }[]): { fetcher: Fetcher; calls: () => number } {
  let count = 0;
  const fetcher: Fetcher = async () => {
    count += 1;
    const body = {
      people: people.map((person) => ({
        names: [{ displayName: person.name }],
        emailAddresses: [{ value: person.email }],
        photos: person.photo ? [{ url: person.photo }] : [],
      })),
    };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { fetcher, calls: () => count };
}

describe.skipIf(!hasTestDatabase)("google directory people", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
  });

  beforeEach(async () => {
    forgetDirectorySync();
    await database.pool.query("DELETE FROM directory_people");
  });

  afterAll(async () => {
    forgetDirectorySync();
    await database.drop();
  });

  const stored = async () =>
    (await database.pool.query<{ email: string; photo_url: string | null }>("SELECT email, photo_url FROM directory_people ORDER BY email")).rows;

  it("updates people in place and drops the ones a newer sync no longer lists", async () => {
    await saveDirectoryPeople(database.pool, [
      { email: "caio.tavares@exemplo.com", name: "Caio Tavares", photoUrl: null },
      { email: "rafa.lima@exemplo.com", name: "Rafa Lima", photoUrl: null },
    ], new Date("2026-11-19T10:00:00Z"));
    await saveDirectoryPeople(database.pool, [{ email: "caio.tavares@exemplo.com", name: "Caio Tavares", photoUrl: CAIO_PHOTO }], NOW);
    expect(await stored()).toEqual([{ email: "caio.tavares@exemplo.com", photo_url: CAIO_PHOTO }]);
  });

  it("keeps what it has when Google lists nobody", async () => {
    await saveDirectoryPeople(database.pool, [{ email: "caio.tavares@exemplo.com", name: "Caio Tavares", photoUrl: null }], new Date("2026-11-19T10:00:00Z"));
    await saveDirectoryPeople(database.pool, [], NOW);
    expect(await stored()).toHaveLength(1);
  });

  it("only syncs with the directory permission, and at most once a day", async () => {
    const google = directory([{ email: "caio.tavares@exemplo.com", name: "Caio Tavares", photo: CAIO_PHOTO }]);
    expect(await syncDirectoryIfStale(database.pool, { token: "t", scopes: ["openid"] }, NOW, google.fetcher)).toBe(false);
    expect(google.calls()).toBe(0);
    expect(await syncDirectoryIfStale(database.pool, { token: "t", scopes: [DIRECTORY_SCOPE] }, NOW, google.fetcher)).toBe(true);
    expect(await stored()).toEqual([{ email: "caio.tavares@exemplo.com", photo_url: CAIO_PHOTO }]);
    forgetDirectorySync();
    const later = new Date(NOW.getTime() + 60 * 60 * 1000);
    expect(await syncDirectoryIfStale(database.pool, { token: "t", scopes: [DIRECTORY_SCOPE] }, later, google.fetcher)).toBe(false);
    expect(google.calls()).toBe(1);
    const nextDay = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
    expect(await syncDirectoryIfStale(database.pool, { token: "t", scopes: [DIRECTORY_SCOPE] }, nextDay, google.fetcher)).toBe(true);
    expect(google.calls()).toBe(2);
  });

  it("logs and moves on when Google refuses", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const refusing: Fetcher = async () => new Response("{}", { status: 403 });
    expect(await syncDirectoryIfStale(database.pool, { token: "t", scopes: [DIRECTORY_SCOPE] }, NOW, refusing)).toBe(false);
    expect(quiet).toHaveBeenCalledWith("[aveia] directory sync failed", "directory-http-403");
    quiet.mockRestore();
  });

  it("prefers the photo of the person's own login and falls back to the directory", async () => {
    const caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    await setAvatar(database.pool, caio.id, "https://lh3.googleusercontent.com/a/caio-login");
    await saveDirectoryPeople(database.pool, [
      { email: "caio.tavares@exemplo.com", name: "Caio Tavares", photoUrl: CAIO_PHOTO },
      { email: "bruna.reis@exemplo.com", name: "Bruna Reis", photoUrl: BRUNA_PHOTO },
    ], NOW);
    const photos = await photosByEmail(database.pool, ["Caio.Tavares@exemplo.com", "bruna.reis@exemplo.com", "fora@parceira.com", null, ""]);
    expect(Object.fromEntries(photos)).toEqual({
      "caio.tavares@exemplo.com": "https://lh3.googleusercontent.com/a/caio-login",
      "bruna.reis@exemplo.com": BRUNA_PHOTO,
    });
  });
});
