import { describe, expect, it } from "vitest";
import { featuredFolderIds, parseRecentFolderIds, REMEMBERED_FOLDER_LIMIT, withFolderVisit } from "@/lib/recent-folders";

const team = (id: string, isMember = false) => ({ id, isMember });
const everyTeam = [team("tecnologia", true), team("comercial"), team("conteudo"), team("cx"), team("executivo"), team("financeiro")];

describe("times em destaque na sidebar", () => {
  it("quem não é admin vê todos os times, sem acordeão", () => {
    expect(featuredFolderIds(everyTeam, ["financeiro"], false)).toEqual(everyTeam.map((folder) => folder.id));
  });

  it("admin sem histórico vê no topo os times de que é membro", () => {
    expect(featuredFolderIds(everyTeam, [], true)).toEqual(["tecnologia"]);
  });

  it("admin vê os três últimos times abertos, do mais recente pro mais antigo", () => {
    expect(featuredFolderIds(everyTeam, ["cx", "financeiro", "comercial", "conteudo"], true)).toEqual(["cx", "financeiro", "comercial"]);
  });

  it("o time de que é membro completa o topo quando o histórico é curto", () => {
    expect(featuredFolderIds(everyTeam, ["comercial"], true)).toEqual(["comercial", "tecnologia"]);
  });

  it("time que saiu da lista some do histórico", () => {
    expect(featuredFolderIds(everyTeam, ["arquivado", "cx"], true)).toEqual(["cx", "tecnologia"]);
  });

  it("lista curta não esconde time nenhum", () => {
    const fewTeams = everyTeam.slice(0, 4);
    expect(featuredFolderIds(fewTeams, ["cx"], true)).toEqual(fewTeams.map((folder) => folder.id));
  });

  it("admin sem histórico e sem time vê todos", () => {
    const strangerTeams = everyTeam.map((folder) => team(folder.id));
    expect(featuredFolderIds(strangerTeams, [], true)).toEqual(strangerTeams.map((folder) => folder.id));
  });

  it("abrir um time o põe no começo do histórico, sem repetir", () => {
    expect(withFolderVisit(["cx", "comercial"], "comercial")).toEqual(["comercial", "cx"]);
    const full = Array.from({ length: REMEMBERED_FOLDER_LIMIT }, (_, index) => `time-${index}`);
    expect(withFolderVisit(full, "novo")).toEqual(["novo", ...full.slice(0, REMEMBERED_FOLDER_LIMIT - 1)]);
  });

  it("histórico estragado vira lista vazia", () => {
    expect(parseRecentFolderIds({ ids: 1 })).toEqual([]);
    expect(parseRecentFolderIds(["cx", 3, null, "comercial"])).toEqual(["cx", "comercial"]);
  });
});
