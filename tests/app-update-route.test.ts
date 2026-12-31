import { afterEach, describe, expect, it, vi } from "vitest";

const call = async (target: string, arch: string, version: string) => {
  const { GET } = await import("@/app/api/app/update/[target]/[arch]/[version]/route");
  return GET(new Request(`http://aveia.test/api/app/update/${encodeURIComponent(target)}/${arch}/${version}`), { params: Promise.resolve({ target, arch, version }) });
};

describe("rota de atualização do app", () => {
  afterEach(() => vi.restoreAllMocks());

  it("recusa alvo, arquitetura e versão fora da lista antes de buscar qualquer coisa", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const forged: [string, string, string][] = [
      ["https://atacante.exemplo.com", "x86_64", "0.1.0"],
      ["linux-deb", "x86_64", "../../etc"],
      ["linux", "mips", "0.1.0"],
      ["windows-msi", "x86_64", "0.1.0"],
      ["linux@atacante.exemplo.com", "x86_64", "0.1.0"],
    ];
    for (const [target, arch, version] of forged) {
      const response = await call(target, arch, version);
      expect(response.status).toBe(400);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
