(function (root) {
  const CONNECT_SCRIPT = "aveia-connect";
  const CONNECT_FILES = ["aveia-origin.js", "aveia-connect.js"];
  const MEET = "https://meet.google.com/*";
  const PROBE_PATH = "/api/ext/me";
  const PROBE_TIMEOUT = 10000;

  function createServers({ ext, storage, fetch, origins = root.AveiaOrigin, timeout = PROBE_TIMEOUT }) {
    const { accountIn, originOf, patternOf } = origins;
    let queue = Promise.resolve();
    let choices = Promise.resolve();

    const current = async () => accountIn(await storage.get(origins.KEYS)).baseUrl;

    const canReach = async (origin) => {
      if (!origin) return false;
      try { return await ext.permissions.contains({ origins: [patternOf(origin)] }); } catch { return false; }
    };

    const giveUp = async (origin) => {
      try { await ext.permissions.remove({ origins: [patternOf(origin)] }); } catch {}
    };

    async function register() {
      const origin = await current();
      const wanted = (await canReach(origin)) ? patternOf(origin) : "";
      let known = [];
      try { known = await ext.scripting.getRegisteredContentScripts({ ids: [CONNECT_SCRIPT] }); } catch {}
      const registered = known.length ? known[0].matches[0] : "";
      if (registered === wanted) return;
      if (registered) await ext.scripting.unregisterContentScripts({ ids: [CONNECT_SCRIPT] });
      if (wanted) await ext.scripting.registerContentScripts([{ id: CONNECT_SCRIPT, matches: [wanted], js: CONNECT_FILES, runAt: "document_start" }]);
    }

    function watch() {
      queue = queue.then(register).catch(() => {});
      return queue;
    }

    async function probe(origin) {
      let res;
      try { res = await fetch(`${origin}${PROBE_PATH}`, { method: "GET", credentials: "omit", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(timeout) }); } catch { return "offline"; }
      if (res.status !== 401) return res.status >= 500 ? "offline" : "stranger";
      try { return (await res.json()).error === "unauthenticated" ? "" : "stranger"; } catch { return "stranger"; }
    }

    async function chooseNow(address) {
      const origin = originOf(address);
      if (!origin) return { ok: false, error: "invalid" };
      if (!(await canReach(origin))) return { ok: false, error: "no-access" };
      const before = await current();
      const sameHost = !!before && patternOf(before) === patternOf(origin);
      const wrong = await probe(origin);
      if (wrong) {
        if (!sameHost) await giveUp(origin);
        return { ok: false, error: wrong };
      }
      await storage.set({ server: origin, ...(origin === before ? {} : { aveia: { baseUrl: origin, token: "", email: "", name: "" } }) });
      if (before && !sameHost) await giveUp(before);
      await watch();
      return { ok: true, origin };
    }

    function choose(address) {
      const mine = choices.then(() => chooseNow(address));
      choices = mine.catch(() => {});
      return mine;
    }

    async function adoptGranted() {
      if (await current()) return;
      let granted = [];
      try { granted = (await ext.permissions.getAll()).origins || []; } catch {}
      const hosts = granted.filter((pattern) => pattern.startsWith("https://") && pattern !== MEET);
      const origin = hosts.length === 1 ? originOf(hosts[0].replace(/\/\*$/, "")) : "";
      if (origin) await storage.set({ server: origin });
    }

    return { current, canReach, watch, choose, adoptGranted };
  }

  const api = { CONNECT_SCRIPT, createServers };
  root.AveiaServers = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
