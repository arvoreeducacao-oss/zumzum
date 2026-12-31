import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { joinKindOf, joinLinkOf, toAgendaItems, toDayItems } from "@/lib/calendar/agenda-items";
import { consentUrl, exchangeCode, getEvent, GoogleRefusal, listEventsBetween, listShownCalendars, MAX_CALENDARS, refreshAccess, shownCalendarIds, type Fetcher } from "@/lib/calendar/google";
import { parseSealKey, seal, unseal } from "@/lib/calendar/seal";
import { calendarSettings } from "@/lib/calendar/settings";
import { dayBounds } from "@/lib/format";

const settings = { clientId: "client-id", clientSecret: "client-secret", sealKey: randomBytes(32) };
const NOW = new Date("2026-10-07T17:00:00Z");

function idToken(claims: Record<string, unknown>): string {
  return `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
}

function answering(status: number, body: unknown): Fetcher {
  return async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("segredo da agenda guardado no banco", () => {
  it("abre o que fechou e recusa chave errada ou texto mexido", () => {
    const key = randomBytes(32);
    const sealed = seal("refresh-token", key);
    expect(sealed).not.toContain("refresh-token");
    expect(unseal(sealed, key)).toBe("refresh-token");
    expect(unseal(sealed, randomBytes(32))).toBeNull();
    expect(unseal(`${sealed}x`, key)).toBeNull();
    expect(unseal("qualquer coisa", key)).toBeNull();
  });

  it("só aceita chave de 32 bytes", () => {
    expect(parseSealKey(randomBytes(32).toString("base64"))?.length).toBe(32);
    expect(parseSealKey(randomBytes(16).toString("base64"))).toBeNull();
    expect(parseSealKey(undefined)).toBeNull();
  });

  it("a agenda fica desligada enquanto faltar credencial ou chave", () => {
    const key = randomBytes(32).toString("base64");
    expect(calendarSettings({ GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b" })).toBeNull();
    expect(calendarSettings({ GOOGLE_CLIENT_ID: "a", AVEIA_TOKEN_KEY: key })).toBeNull();
    expect(calendarSettings({ GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b", AVEIA_TOKEN_KEY: key })?.clientId).toBe("a");
  });
});

describe("pedido de permissão ao Google", () => {
  it("pede só leitura de eventos e da lista de agendas, acesso contínuo e sugere a conta de quem está logado", () => {
    const url = new URL(consentUrl(settings, "https://aveia.test/api/calendar/callback", "estado", "ana@exemplo.com"));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toBe("openid email profile https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/directory.readonly");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("state")).toBe("estado");
    expect(url.searchParams.get("login_hint")).toBe("ana@exemplo.com");
    expect(url.toString()).not.toContain("client-secret");
  });

  it("lê o e-mail confirmado e o acesso contínuo da resposta", async () => {
    const grant = await exchangeCode(
      settings,
      "codigo",
      "https://aveia.test/api/calendar/callback",
      answering(200, { access_token: "a", expires_in: 3599, refresh_token: "r", scope: "openid email", id_token: idToken({ email: "Ana@Exemplo.com", email_verified: true }) }),
    );
    expect(grant).toMatchObject({ accessToken: "a", refreshToken: "r", email: "ana@exemplo.com", expiresInSeconds: 3599, scopes: ["openid", "email"] });
  });

  it("lê a foto de perfil só quando ela mora no Google", async () => {
    const withPicture = (picture: unknown) =>
      exchangeCode(settings, "c", "https://aveia.test/x", answering(200, { access_token: "a", id_token: idToken({ email: "ana@exemplo.com", email_verified: true, picture }) }));
    expect((await withPicture("https://lh3.googleusercontent.com/a/abc=s96-c")).picture).toBe("https://lh3.googleusercontent.com/a/abc=s96-c");
    expect((await withPicture("http://lh3.googleusercontent.com/a/abc")).picture).toBeNull();
    expect((await withPicture("https://googleusercontent.com.exemplo.com/a/abc")).picture).toBeNull();
    expect((await withPicture("javascript:alert(1)")).picture).toBeNull();
    expect((await withPicture("https://ana@lh3.googleusercontent.com:8443/a/abc")).picture).toBe("https://lh3.googleusercontent.com/a/abc");
    expect((await withPicture(undefined)).picture).toBeNull();
  });

  it("não confia em e-mail não confirmado", async () => {
    const grant = await exchangeCode(settings, "c", "https://aveia.test/x", answering(200, { access_token: "a", id_token: idToken({ email: "ana@exemplo.com", email_verified: false }) }));
    expect(grant.email).toBeNull();
  });

  it("separa permissão retirada de Google fora do ar", async () => {
    await expect(refreshAccess(settings, "r", answering(400, { error: "invalid_grant" }))).rejects.toMatchObject({ kind: "revoked" });
    await expect(refreshAccess(settings, "r", answering(503, {}))).rejects.toMatchObject({ kind: "unavailable" });
    await expect(refreshAccess(settings, "r", async () => { throw new Error("rede"); })).rejects.toBeInstanceOf(GoogleRefusal);
    await expect(listEventsBetween("a", NOW, NOW, answering(401, {}))).rejects.toMatchObject({ kind: "revoked" });
    await expect(listEventsBetween("a", NOW, NOW, answering(500, {}))).rejects.toMatchObject({ kind: "unavailable" });
    await expect(listEventsBetween("a", NOW, NOW, answering(403, { error: { errors: [{ reason: "insufficientPermissions" }] } }))).rejects.toMatchObject({ kind: "revoked" });
    await expect(listEventsBetween("a", NOW, NOW, answering(403, { error: { errors: [{ reason: "rateLimitExceeded" }] } }))).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("pede ao Google só o dia e só os campos que a tela usa", async () => {
    let asked = "";
    const fetcher: Fetcher = async (url) => {
      asked = url;
      return new Response(JSON.stringify({ items: [{ id: "1" }] }), { status: 200 });
    };
    const { from, to } = dayBounds(NOW);
    expect(await listEventsBetween("a", from, to, fetcher)).toEqual([{ id: "1" }]);
    const url = new URL(asked);
    expect(url.pathname).toBe("/calendar/v3/calendars/primary/events");
    expect(url.searchParams.get("timeMin")).toBe("2026-10-07T03:00:00.000Z");
    expect(url.searchParams.get("timeMax")).toBe("2026-10-08T03:00:00.000Z");
    expect(url.searchParams.get("singleEvents")).toBe("true");
    expect(url.searchParams.get("fields")).toContain("attendees(self,responseStatus,email,displayName,resource)");
    expect(url.searchParams.get("fields")).not.toContain("organizer");
  });

  it("lê os eventos de outra agenda pelo endereço dela", async () => {
    let asked = "";
    const fetcher: Fetcher = async (url) => {
      asked = url;
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    };
    await listEventsBetween("a", NOW, NOW, fetcher, "familia#contacts@group.v.calendar.google.com");
    expect(new URL(asked).pathname).toBe("/calendar/v3/calendars/familia%23contacts%40group.v.calendar.google.com/events");
    expect(new URL(asked).searchParams.get("fields")).toContain("iCalUID");
  });
});

describe("agendas que a pessoa mostra no Google", () => {
  it("a principal vem primeiro, e das outras só as marcadas que dá para ler", () => {
    expect(
      shownCalendarIds([
        { id: "ana@exemplo.com", primary: true, selected: true, accessRole: "owner" },
        { id: "pessoal@exemplo.com", selected: true, accessRole: "reader" },
        { id: "desmarcada@exemplo.com", selected: false, accessRole: "reader" },
        { id: "so-ocupado@exemplo.com", selected: true, accessRole: "freeBusyReader" },
        { id: "time@group.calendar.google.com", selected: true, accessRole: "writer" },
        { id: "pessoal@exemplo.com", selected: true, accessRole: "reader" },
        { selected: true, accessRole: "reader" },
      ]),
    ).toEqual(["primary", "pessoal@exemplo.com", "time@group.calendar.google.com"]);
  });

  it("lê no máximo um punhado de agendas", () => {
    const many = Array.from({ length: 40 }, (_, index) => ({ id: `agenda-${index}`, selected: true, accessRole: "reader" }));
    expect(shownCalendarIds(many)).toHaveLength(MAX_CALENDARS);
  });

  it("pede a lista só com papel de leitura e falha sem derrubar a conexão", async () => {
    let asked = "";
    const fetcher: Fetcher = async (url) => {
      asked = url;
      return new Response(JSON.stringify({ items: [{ id: "b@exemplo.com", selected: true, accessRole: "reader" }] }), { status: 200 });
    };
    expect(await listShownCalendars("a", fetcher)).toEqual(["primary", "b@exemplo.com"]);
    expect(new URL(asked).pathname).toBe("/calendar/v3/users/me/calendarList");
    expect(new URL(asked).searchParams.get("minAccessRole")).toBe("reader");
    await expect(listShownCalendars("a", answering(403, {}))).rejects.toMatchObject({ kind: "unavailable" });
  });
});

describe("link de chamada de um evento", () => {
  it("só aceita Meet, Zoom e Teams por https", () => {
    expect(joinKindOf("https://meet.google.com/abc-defg-hij")).toBe("meet");
    expect(joinKindOf("https://exemplo.zoom.us/j/123")).toBe("zoom");
    expect(joinKindOf("https://teams.microsoft.com/l/meetup-join/x")).toBe("teams");
    for (const bad of ["http://meet.google.com/abc", "https://meet.google.com.evil.io/abc", "https://evilzoom.us/j/1", "https://user:pass@meet.google.com/a", "javascript:alert(1)", "nada"]) {
      expect(joinKindOf(bad), bad).toBeNull();
    }
  });

  it("prefere o link do Meet do evento e cai para o que está na descrição", () => {
    expect(joinLinkOf({ hangoutLink: "https://meet.google.com/abc-defg-hij", description: "https://exemplo.zoom.us/j/1" })).toEqual({ url: "https://meet.google.com/abc-defg-hij", kind: "meet" });
    expect(joinLinkOf({ conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:+55" }, { entryPointType: "video", uri: "https://meet.google.com/xyz" }] } })?.kind).toBe("meet");
    expect(joinLinkOf({ description: 'Entre em <a href="https://exemplo.zoom.us/j/99?pwd=a">aqui</a>' })).toEqual({ url: "https://exemplo.zoom.us/j/99?pwd=a", kind: "zoom" });
    expect(joinLinkOf({ location: "Sala 2", description: "https://exemplo.com/reuniao" })).toBeNull();
  });
});

describe("reuniões de hoje", () => {
  const event = (id: string, start: string, end: string, extra: Record<string, unknown> = {}) => ({ id, summary: `Reunião ${id}`, start: { dateTime: start }, end: { dateTime: end }, hangoutLink: "https://meet.google.com/abc-defg-hij", ...extra });

  it("marca passada, agora, quase e mais tarde, em ordem de horário", () => {
    const items = toAgendaItems(
      [
        event("tarde", "2026-10-07T19:00:00Z", "2026-10-07T20:00:00Z"),
        event("passou", "2026-10-07T13:00:00Z", "2026-10-07T14:00:00Z"),
        event("quase", "2026-10-07T17:05:00Z", "2026-10-07T17:30:00Z"),
        event("agora", "2026-10-07T16:30:00Z", "2026-10-07T17:30:00Z"),
      ],
      NOW,
    );
    expect(items.map((item) => [item.id, item.moment])).toEqual([["passou", "past"], ["agora", "now"], ["quase", "soon"], ["tarde", "later"]]);
  });

  it("deixa de fora dia inteiro, cancelada, recusada, bloco de foco e fora do escritório", () => {
    const items = toAgendaItems(
      [
        { id: "dia", summary: "Feriado", start: { date: "2026-10-07" }, end: { date: "2026-10-08" } },
        event("cancelada", "2026-10-07T18:00:00Z", "2026-10-07T19:00:00Z", { status: "cancelled" }),
        event("recusada", "2026-10-07T18:00:00Z", "2026-10-07T19:00:00Z", { attendees: [{ self: true, responseStatus: "declined" }] }),
        event("foco", "2026-10-07T18:00:00Z", "2026-10-07T19:00:00Z", { eventType: "focusTime" }),
        event("fora", "2026-10-07T18:00:00Z", "2026-10-07T19:00:00Z", { eventType: "outOfOffice" }),
        event("fica", "2026-10-07T18:00:00Z", "2026-10-07T19:00:00Z", { attendees: [{ self: true, responseStatus: "accepted" }, {}, {}] }),
      ],
      NOW,
    );
    expect(items.map((item) => item.id)).toEqual(["fica"]);
    expect(items[0]?.others).toBe(2);
  });

  it("bloco sem link de chamada não aparece", () => {
    expect(toAgendaItems([event("codando", "2026-10-07T18:00:00Z", "2026-10-07T19:00:00Z", { hangoutLink: undefined, location: "Sala 2" })], NOW)).toEqual([]);
  });

  it("no dia inteiro entra também o que não tem chamada, e só a principal lembra de gravar", () => {
    const items = toDayItems(
      [
        { source: "primary", events: [event("daily", "2026-10-07T18:00:00Z", "2026-10-07T18:15:00Z"), event("codando", "2026-10-07T19:00:00Z", "2026-10-07T20:00:00Z", { hangoutLink: undefined })] },
        { source: "other", events: [event("medico", "2026-10-07T21:00:00Z", "2026-10-07T22:00:00Z", { hangoutLink: undefined }), event("colega", "2026-10-07T20:00:00Z", "2026-10-07T20:30:00Z")] },
      ],
      NOW,
    );
    expect(items.map((item) => [item.id, item.remind, item.joinKind])).toEqual([
      ["daily", true, "meet"],
      ["codando", false, ""],
      ["colega", false, "meet"],
      ["medico", false, ""],
    ]);
  });

  it("o mesmo convite em duas agendas aparece uma vez, como na principal", () => {
    const shared = { iCalUID: "convite@google.com" };
    const items = toDayItems(
      [
        { source: "primary", events: [event("na-principal", "2026-10-07T18:00:00Z", "2026-10-07T19:00:00Z", shared)] },
        { source: "other", events: [event("na-pessoal", "2026-10-07T18:00:00Z", "2026-10-07T19:00:00Z", shared), event("semana-que-vem", "2026-10-08T18:00:00Z", "2026-10-08T19:00:00Z", shared)] },
      ],
      NOW,
    );
    expect(items.map((item) => [item.id, item.remind])).toEqual([["na-principal", true], ["semana-que-vem", false]]);
  });

  it("evento sem título vira Sem título", () => {
    expect(toAgendaItems([{ id: "x", hangoutLink: "https://meet.google.com/abc-defg-hij", start: { dateTime: "2026-10-07T18:00:00Z" }, end: { dateTime: "2026-10-07T19:00:00Z" } }], NOW)[0]?.title).toBe("Sem título");
  });
});

describe("limites do dia no fuso do ZumZum", () => {
  it("o dia de São Paulo vai das 03:00 às 03:00 em UTC", () => {
    const early = dayBounds(new Date("2026-10-08T02:30:00Z"));
    expect(early.from.toISOString()).toBe("2026-10-07T03:00:00.000Z");
    expect(early.to.toISOString()).toBe("2026-10-08T03:00:00.000Z");
    expect(dayBounds(new Date("2026-10-08T03:00:00Z")).from.toISOString()).toBe("2026-10-08T03:00:00.000Z");
  });
});

describe("reading one event of the agenda", () => {
  it("asks Google for the event by its id, with the same fields as the day", async () => {
    let asked = "";
    const fetcher: Fetcher = async (url) => {
      asked = url;
      return new Response(JSON.stringify({ id: "abc_20261007T170000Z", summary: "Retro" }), { status: 200 });
    };
    expect(await getEvent("a", "abc_20261007T170000Z", fetcher)).toEqual({ id: "abc_20261007T170000Z", summary: "Retro" });
    const url = new URL(asked);
    expect(url.pathname).toBe("/calendar/v3/calendars/primary/events/abc_20261007T170000Z");
    expect(url.searchParams.get("fields")).toContain("attendees(self,responseStatus,email,displayName,resource)");
    expect(url.searchParams.get("fields")).not.toContain("items(");
  });

  it("returns nothing for an event that was removed, and keeps revoked apart from Google being down", async () => {
    expect(await getEvent("a", "gone", answering(404, {}))).toBeNull();
    expect(await getEvent("a", "gone", answering(410, {}))).toBeNull();
    await expect(getEvent("a", "x", answering(401, {}))).rejects.toMatchObject({ kind: "revoked" });
    await expect(getEvent("a", "x", answering(500, {}))).rejects.toMatchObject({ kind: "unavailable" });
  });
});
