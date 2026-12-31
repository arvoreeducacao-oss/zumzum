const ext = globalThis.browser || globalThis.chrome;
if (typeof importScripts === "function" && !globalThis.AveiaDestinations) importScripts("aveia-origin.js", "destinations.js", "servers.js");
const OWN_PAGES = ext.runtime.getURL("");

const area = (name) => ({ get: (key) => ext.storage[name].get(key), set: (items) => ext.storage[name].set(items) });
const ask = (url, init) => fetch(url, init);
const servers = globalThis.AveiaServers.createServers({ ext, storage: area("local"), fetch: ask });
const router = globalThis.AveiaDestinations.createRouter({
  fetch: ask,
  storage: area("local"),
  memory: area(ext.storage.session ? "session" : "local"),
  canReach: servers.canReach
});

const ACTS = {
  "aveia-speakers": (message) => router.speakers({ room: message.room, inCall: message.inCall === true, left: message.left === true, gone: message.gone === true, turns: message.turns, captions: message.captions }),
  "aveia-chat": (message) => router.chat({ room: message.room, messages: message.messages }),
  "aveia-state": (message) => router.look({ refresh: message.refresh === true }),
  "aveia-consent-posted": (message) => router.consentPosted(String(message.meetingId || ""))
};

const OWN_PAGE_ACTS = {
  "aveia-sign-out": () => router.signOut(),
  "aveia-use-server": async (message) => {
    const used = await servers.choose(message.address);
    return { ...used, state: used.ok ? await router.accountChanged() : await router.look() };
  }
};

const actFor = (message, sender) => {
  if (!message || sender.id !== ext.runtime.id) return null;
  if (Object.hasOwn(ACTS, message.type)) return ACTS[message.type];
  return Object.hasOwn(OWN_PAGE_ACTS, message.type) && String(sender.url || "").startsWith(OWN_PAGES) ? OWN_PAGE_ACTS[message.type] : null;
};

ext.runtime.onMessage.addListener((message, sender, respond) => {
  const act = actFor(message, sender);
  if (!act) return false;
  Promise.resolve().then(() => act(message)).then(respond, (wrong) => respond({ error: String(wrong && wrong.message || wrong) }));
  return true;
});

ext.storage.onChanged.addListener((changes, name) => { if (name === "local" && (changes.aveia || changes.server)) router.accountChanged(); });

const accessChanged = async () => { await servers.watch(); await router.accountChanged(); };
ext.permissions.onAdded.addListener(accessChanged);
ext.permissions.onRemoved.addListener(accessChanged);

ext.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === "update") await servers.adoptGranted();
  await servers.watch();
  if (reason === "install" && !(await servers.current())) ext.runtime.openOptionsPage();
});

servers.watch();
