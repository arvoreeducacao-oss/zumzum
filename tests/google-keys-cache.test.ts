import { beforeEach, describe, expect, it, vi } from "vitest";

const START = 1_000_000;

function google(cacheControl?: string) {
  return vi.fn(async () =>
    Response.json({ keys: [{ kid: "k1", kty: "RSA" }] }, { headers: cacheControl ? { "cache-control": cacheControl } : {} }),
  );
}

describe("the Google keys are kept for as long as Google says", () => {
  beforeEach(() => vi.resetModules());

  it("asks again only after the announced time", async () => {
    const { fetchGoogleKeys } = await import("@/lib/google-id-token");
    const request = google("public, max-age=600, must-revalidate");
    await fetchGoogleKeys(request, START);
    await fetchGoogleKeys(request, START + 599_000);
    expect(request).toHaveBeenCalledTimes(1);
    await fetchGoogleKeys(request, START + 600_000);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("keeps them for five minutes when Google says nothing", async () => {
    const { fetchGoogleKeys } = await import("@/lib/google-id-token");
    const request = google();
    await fetchGoogleKeys(request, START);
    await fetchGoogleKeys(request, START + 299_000);
    expect(request).toHaveBeenCalledTimes(1);
    await fetchGoogleKeys(request, START + 300_000);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not keep a failed answer", async () => {
    const { fetchGoogleKeys } = await import("@/lib/google-id-token");
    const failing = vi.fn(async () => new Response(null, { status: 503 }));
    await expect(fetchGoogleKeys(failing, START)).rejects.toThrow();
    const request = google();
    expect(await fetchGoogleKeys(request, START)).toHaveLength(1);
  });
});
