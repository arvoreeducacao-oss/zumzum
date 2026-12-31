import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFolder, addFolderMemberByEmail, updateFolder } from "@/lib/folders";
import { glossaryForUser } from "@/lib/glossary";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

describe.skipIf(!hasTestDatabase)("rotas do glossário do time", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let caio: { id: string; email: string; name: string };
  let dani: { id: string; email: string; name: string };
  let teamId: string;
  let publicTeamId: string;
  const previousEnv = { ...process.env };

  const call = async (method: "GET" | "POST", folderId: string, email: string | null, body?: unknown, extra: Record<string, string> = {}) => {
    const route = await import("@/app/api/folders/[id]/glossary/route");
    const headers: Record<string, string> = { "content-type": "application/json", ...extra };
    if (email) headers["x-auth-request-email"] = email;
    const request = new Request(`http://aveia.test/api/folders/${folderId}/glossary`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return route[method](request, { params: Promise.resolve({ id: folderId }) });
  };

  const remove = async (folderId: string, termId: string, email: string) => {
    const { DELETE } = await import("@/app/api/folders/[id]/glossary/[termId]/route");
    return DELETE(new Request(`http://aveia.test/api/folders/${folderId}/glossary/${termId}`, { method: "DELETE", headers: { "x-auth-request-email": email } }), { params: Promise.resolve({ id: folderId, termId }) });
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "lia.moreira@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    dani = await insertUser(database.pool, "dani.prado@exemplo.com", "Dani Prado");
    teamId = await createFolder(database.pool, lia.id, "Produto", { joinCreator: false });
    await addFolderMemberByEmail(database.pool, teamId, lia, caio.email);
    publicTeamId = await createFolder(database.pool, lia.id, "Toda a empresa", { joinCreator: false });
    await updateFolder(database.pool, publicTeamId, lia, { isPublic: true });
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("membro lê e adiciona; repetido e vazio dão 400; outro site dá 403", async () => {
    expect((await call("GET", teamId, null)).status).toBe(401);
    const added = await call("POST", teamId, caio.email, { term: " BNCC ", note: "Base Nacional Comum Curricular" });
    expect(added.status).toBe(201);
    expect(((await added.json()) as { term: { term: string } }).term.term).toBe("BNCC");
    expect((await call("POST", teamId, caio.email, { term: "bncc" })).status).toBe(400);
    expect((await call("POST", teamId, caio.email, { term: "   " })).status).toBe(400);
    expect((await call("POST", teamId, caio.email, { term: "x".repeat(61) })).status).toBe(400);
    expect((await call("POST", teamId, caio.email, { term: "Outro" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    const listed = await call("GET", teamId, caio.email);
    expect(((await listed.json()) as { terms: { term: string }[] }).terms.map((entry) => entry.term)).toEqual(["BNCC"]);
  });

  it("quem não está no time não lê time privado nem muda time público", async () => {
    expect((await call("GET", teamId, dani.email)).status).toBe(404);
    expect((await call("POST", teamId, dani.email, { term: "Invasão" })).status).toBe(404);
    expect((await call("GET", publicTeamId, dani.email)).status).toBe(200);
    expect((await call("POST", publicTeamId, dani.email, { term: "Invasão" })).status).toBe(403);
    expect((await call("POST", publicTeamId, lia.email, { term: "Órbita" })).status).toBe(201);
  });

  it("tirar é só marcar como tirado, e quem não é do time não tira", async () => {
    const created = (await (await call("POST", teamId, caio.email, { term: "North Pad" })).json()) as { term: { id: string } };
    expect((await remove(teamId, created.term.id, dani.email)).status).toBe(404);
    expect((await remove(publicTeamId, created.term.id, lia.email)).status).toBe(404);
    expect((await remove(teamId, created.term.id, caio.email)).status).toBe(200);
    const row = await database.pool.query("SELECT removed_at FROM glossary_terms WHERE id = $1", [created.term.id]);
    expect(row.rows[0].removed_at).not.toBeNull();
    expect((await call("POST", teamId, caio.email, { term: "North Pad" })).status).toBe(201);
  });

  it("as notas de cada pessoa usam só o glossário dos times em que ela está", async () => {
    expect((await glossaryForUser(database.pool, caio.id)).map((entry) => entry.term).sort()).toEqual(["BNCC", "North Pad"]);
    expect(await glossaryForUser(database.pool, dani.id)).toEqual([]);
    await database.pool.query("UPDATE folder_members SET removed_at = now() WHERE folder_id = $1 AND user_id = $2", [teamId, caio.id]);
    expect(await glossaryForUser(database.pool, caio.id)).toEqual([]);
  });
});
