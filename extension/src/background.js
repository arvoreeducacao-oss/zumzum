const ext = globalThis.browser || globalThis.chrome;
if (typeof importScripts === "function" && !globalThis.AveiaDestinations) importScripts("aveia-origin.js", "destinations.js");
const LOCAL_SCRIPT = "aveia-connect-local";
let localScript = null;

const area = (name) => ({ get: (key) => ext.storage[name].get(key), set: (items) => ext.storage[name].set(items) });
const router = globalThis.AveiaDestinations.createRouter({
  fetch: (url, init) => fetch(url, init),
  storage: area("local"),
  memory: area(ext.storage.session ? "session" : "local")
});

async function watchLocal() {
  const origins = globalThis.AveiaOrigin.LOCAL_PATTERNS;
  let allowed = false;
  try { allowed = await ext.permissions.contains({ origins }); } catch {}
  const files = ["aveia-origin.js", "aveia-connect.js"];
  if (ext.scripting && ext.scripting.registerContentScripts) {
    let known = [];
    try { known = await ext.scripting.getRegisteredContentScripts({ ids: [LOCAL_SCRIPT] }); } catch {}
    if (allowed && !known.length) await ext.scripting.registerContentScripts([{ id: LOCAL_SCRIPT, matches: origins, js: files, runAt: "document_start" }]).catch(() => {});
    if (!allowed && known.length) await ext.scripting.unregisterContentScripts({ ids: [LOCAL_SCRIPT] }).catch(() => {});
    return allowed;
  }
  if (ext.contentScripts && ext.contentScripts.register) {
    if (allowed && !localScript) localScript = await ext.contentScripts.register({ matches: origins, js: files.map((file) => ({ file })), runAt: "document_start" }).catch(() => null);
    if (!allowed && localScript) { await localScript.unregister().catch(() => {}); localScript = null; }
  }
  return allowed;
}

const ACTS = {
  "aveia-speakers": (message) => router.speakers({ room: message.room, inCall: message.inCall === true, left: message.left === true, gone: message.gone === true, turns: message.turns, captions: message.captions }),
  "aveia-chat": (message) => router.chat({ room: message.room, messages: message.messages }),
  "aveia-state": (message) => router.look({ refresh: message.refresh === true }),
  "aveia-consent-posted": (message) => router.consentPosted(String(message.meetingId || "")),
  "aveia-sign-out": () => router.signOut(),
  "aveia-local": async () => ({ local: await watchLocal() })
};

ext.runtime.onMessage.addListener((message, sender, respond) => {
  const act = message && ACTS[message.type];
  if (!act || sender.id !== ext.runtime.id) return false;
  Promise.resolve().then(() => act(message, sender)).then(respond, (wrong) => respond({ error: String(wrong && wrong.message || wrong) }));
  return true;
});

ext.storage.onChanged.addListener((changes, name) => { if (name === "local" && changes.aveia) router.accountChanged(); });
if (ext.permissions && ext.permissions.onAdded) { ext.permissions.onAdded.addListener(watchLocal); ext.permissions.onRemoved.addListener(watchLocal); }
watchLocal();
