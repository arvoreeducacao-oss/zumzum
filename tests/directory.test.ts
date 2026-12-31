import { describe, expect, it } from "vitest";
import { GoogleRefusal, type Fetcher } from "@/lib/calendar/google";
import { listDirectoryPeople, toDirectoryPerson } from "@/lib/directory";

const PHOTO = "https://lh3.googleusercontent.com/a/photo-caio";

describe("toDirectoryPerson", () => {
  it("takes the primary email in lower case, the primary name and the first real photo", () => {
    const person = toDirectoryPerson({
      names: [{ displayName: "Caio T." }, { displayName: "Caio Tavares", metadata: { primary: true } }],
      emailAddresses: [{ value: "caio@outro.com" }, { value: " Caio.Tavares@Exemplo.com ", metadata: { primary: true } }],
      photos: [{ url: "https://lh3.googleusercontent.com/a/default", default: true }, { url: PHOTO }],
    });
    expect(person).toEqual({ email: "caio.tavares@exemplo.com", name: "Caio Tavares", photoUrl: PHOTO });
  });

  it("drops a person without email and keeps a person without a usable photo", () => {
    expect(toDirectoryPerson({ names: [{ displayName: "Sem E-mail" }] })).toBeNull();
    expect(toDirectoryPerson({ emailAddresses: [{ value: "bruna.reis@exemplo.com" }], photos: [{ url: "https://example.com/bruna.png" }] })).toEqual({
      email: "bruna.reis@exemplo.com",
      name: "",
      photoUrl: null,
    });
  });
});

describe("listDirectoryPeople", () => {
  it("follows the page token and asks for the domain profiles with the bearer token", async () => {
    const urls: URL[] = [];
    const headers: string[] = [];
    const fetcher: Fetcher = async (url, init) => {
      const parsed = new URL(url);
      urls.push(parsed);
      headers.push(new Headers(init?.headers).get("authorization") ?? "");
      const body = parsed.searchParams.get("pageToken")
        ? { people: [{ emailAddresses: [{ value: "bruna.reis@exemplo.com" }] }] }
        : { people: [{ emailAddresses: [{ value: "caio.tavares@exemplo.com" }] }], nextPageToken: "next" };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const people = await listDirectoryPeople("token-1", fetcher);
    expect(people.map((person) => person.email)).toEqual(["caio.tavares@exemplo.com", "bruna.reis@exemplo.com"]);
    expect(urls[0]?.searchParams.get("sources")).toBe("DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE");
    expect(urls[0]?.searchParams.get("readMask")).toBe("names,emailAddresses,photos");
    expect(urls[1]?.searchParams.get("pageToken")).toBe("next");
    expect(headers).toEqual(["Bearer token-1", "Bearer token-1"]);
  });

  it("turns a refused answer into a Google refusal", async () => {
    const fetcher: Fetcher = async () => new Response("{}", { status: 403 });
    await expect(listDirectoryPeople("token-1", fetcher)).rejects.toBeInstanceOf(GoogleRefusal);
  });
});
