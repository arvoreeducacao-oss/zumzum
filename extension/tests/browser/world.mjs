import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const TEAM = "https://zumzum.example";
export const OTHER = "https://notes.northwind.example";
export const STRANGER = "https://shop.example";

const connectPage = (origin) => `<!doctype html><title>Connect</title><p id="said">waiting</p><script>
addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  if (event.data?.type === "aveia-extension-ready" && document.title === "Connect") { document.title = "Sent"; postMessage({ type: "aveia-extension-token", token: ${JSON.stringify(`token-of-${new URL(origin).hostname}`)}, email: "lia.moreira@northwind.example", baseUrl: location.origin }, location.origin); }
  if (event.data?.type === "aveia-extension-connected") document.querySelector("#said").textContent = "connected";
});
</script>`;

const callPage = `<!doctype html><title>Call</title>
<div data-participant-id="p0"><span class="notranslate">Lia Moreira</span><div class="aGWPv"></div></div>
<div data-participant-id="p1"><span class="notranslate">Caio Tavares</span><div class="kssMZb"></div></div>
<button aria-label="Leave call">Leave</button>`;

function certificate() {
  const folder = mkdtempSync(join(tmpdir(), "zumzum-cert-"));
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=zumzum.example"], { stdio: "ignore" });
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

const bodyOf = async (req) => {
  const parts = [];
  for await (const part of req) parts.push(part);
  return parts.length ? JSON.parse(Buffer.concat(parts).toString()) : null;
};

export async function openWorld() {
  const world = { calls: [], recording: false };
  const servers = new Set([TEAM, OTHER]);

  const answerApi = async (req, origin) => {
    const token = (req.headers.authorization || "").replace(/^Bearer /, "");
    const body = await bodyOf(req);
    world.calls.push({ origin, path: req.url, token, body });
    if (token !== `token-of-${new URL(origin).hostname}`) return [401, { error: "unauthenticated", message: "no token" }];
    if (req.url === "/api/ext/me") return [200, { email: "lia.moreira@northwind.example", name: "Lia Moreira" }];
    if (req.url === "/api/ext/speakers") return [200, { recording: world.recording, meetingId: world.recording ? "m1" : null }];
    return [200, {}];
  };

  const server = createServer(certificate(), async (req, res) => {
    const origin = `https://${req.headers.host}`;
    const reply = (status, type, text) => { res.writeHead(status, { "content-type": type }); res.end(text); };
    if (servers.has(origin) && req.url.startsWith("/api/ext/")) {
      const [status, said] = await answerApi(req, origin);
      return reply(status, "application/json", JSON.stringify(said));
    }
    if (servers.has(origin)) return reply(200, "text/html", connectPage(origin));
    if (origin === "https://meet.google.com") return reply(200, "text/html", callPage);
    world.calls.push({ origin, path: req.url, token: req.headers.authorization || "", body: null });
    return reply(200, "text/html", "<title>A shop</title>");
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  return Object.assign(world, {
    port: server.address().port,
    to: (origin) => world.calls.filter((call) => call.origin === origin),
    close: () => { server.closeAllConnections(); server.close(); },
  });
}
