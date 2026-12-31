(function (root) {
  const TOKEN_MIN = 16;
  const TOKEN_MAX = 4096;

  function readHandoff(event, page, originOf) {
    const { origin } = page.location;
    if (!event || event.source !== page || event.origin !== origin) return null;
    const data = event.data;
    if (!data || typeof data !== "object" || data.type !== "aveia-extension-token") return null;
    const token = typeof data.token === "string" ? data.token.trim() : "";
    if (token.length < TOKEN_MIN || token.length > TOKEN_MAX || /\s/.test(token)) return null;
    if (data.baseUrl != null && originOf(data.baseUrl) !== origin) return null;
    return { baseUrl: origin, token, email: typeof data.email === "string" ? data.email.trim().slice(0, 200) : "" };
  }

  async function listen({ page, storage, origins, now = Date.now }) {
    const { origin } = page.location;
    const isChosen = async () => {
      try { return origins.accountIn(await storage.get(origins.KEYS)).baseUrl === origin; } catch { return false; }
    };
    if (!(await isChosen())) return null;
    const heard = async (event) => {
      const handed = readHandoff(event, page, origins.originOf);
      if (!handed || !(await isChosen())) return false;
      try { await storage.set({ aveia: { ...handed, connectedAt: now() } }); } catch { return false; }
      page.postMessage({ type: "aveia-extension-connected" }, origin);
      return true;
    };
    const announce = () => page.postMessage({ type: "aveia-extension-ready" }, origin);
    page.addEventListener("message", heard);
    announce();
    const doc = page.document;
    if (doc && doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", announce, { once: true });
    if (doc && doc.readyState !== "complete") page.addEventListener("load", announce, { once: true });
    return heard;
  }

  const api = { readHandoff, listen };
  root.AveiaConnect = api;
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  const ext = root.browser || root.chrome;
  if (ext && ext.storage && root.AveiaOrigin && typeof root.addEventListener === "function") listen({ page: root.window || root, storage: ext.storage.local, origins: root.AveiaOrigin });
})(typeof globalThis !== "undefined" ? globalThis : this);
