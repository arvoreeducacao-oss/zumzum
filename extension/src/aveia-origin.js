(function (root) {
  const BUILT_FOR = "__AVEIA_ORIGIN__";
  const LOCAL_HOSTS = ["localhost", "127.0.0.1"];
  const PLAIN_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;
  const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
  const LOCAL_START = /^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i;
  const KEYS = ["server", "aveia"];

  function originOf(address) {
    const typed = typeof address === "string" ? address.trim() : "";
    if (!typed) return "";
    let parsed;
    try { parsed = new URL(HAS_SCHEME.test(typed) ? typed : `${LOCAL_START.test(typed) ? "http" : "https"}://${typed}`); } catch { return ""; }
    if (parsed.username || parsed.password || !PLAIN_HOST.test(parsed.hostname)) return "";
    if (parsed.protocol === "https:") return parsed.origin;
    return parsed.protocol === "http:" && LOCAL_HOSTS.includes(parsed.hostname) ? parsed.origin : "";
  }

  function patternOf(origin) {
    const { protocol, hostname } = new URL(origin);
    return `${protocol}//${hostname}/*`;
  }

  function at(address) {
    const DEFAULT_BASE = /^https:\/\/[^\/\s]+$/.test(String(address || "")) ? address : "";

    function accountIn(saved) {
      const { server, aveia } = saved || {};
      const kept = aveia && typeof aveia === "object" ? aveia : {};
      const keptAt = originOf(kept.baseUrl);
      const baseUrl = originOf(server) || DEFAULT_BASE || keptAt;
      return { baseUrl, kept: baseUrl && keptAt === baseUrl ? kept : {} };
    }

    return { DEFAULT_BASE, KEYS, originOf, patternOf, accountIn, at };
  }

  const api = at(BUILT_FOR);
  root.AveiaOrigin = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
