import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

const PORT = Number(process.env.PORT) || 4680;
const TOKEN = randomBytes(24).toString("hex");
const HERE = `http://localhost:${PORT}`;
const LINES_MAX = 200;

let recording = true;
let questions = 0;
const lines = new Map();

const STYLE = "<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 24px}li{margin:4px 0}button{font:inherit;padding:8px 16px}</style>";

const connectPage = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Connect the extension</title>${STYLE}
<h1>Connect the extension</h1><p id="said" role="status">Looking for the extension in this browser.</p><p><a href="/">See what arrives</a></p>
<script>
let sent = false;
addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin || !event.data) return;
  if (event.data.type === "aveia-extension-ready" && !sent) { sent = true; postMessage({ type: "aveia-extension-token", token: "${TOKEN}", email: "lia.moreira@northwind.example", baseUrl: location.origin }, location.origin); }
  if (event.data.type === "aveia-extension-connected") document.querySelector("#said").textContent = "The extension is connected.";
});
</script></html>`;

const homePage = `<!doctype html><html lang="en"><meta charset="utf-8"><title>ZumZum stand-in</title>${STYLE}
<h1>What the extension sends</h1><p id="state" role="status"></p><button id="toggle" type="button"></button><ul id="lines"></ul>
<script>
const at = (id) => document.getElementById(id);
async function look(change) {
  const said = await (await fetch("/lines", { method: change ? "POST" : "GET" })).json();
  at("state").textContent = (said.recording ? "Recording. " : "Not recording. ") + said.questions + " questions so far.";
  at("toggle").textContent = said.recording ? "Stop recording" : "Start recording";
  at("lines").replaceChildren(...said.lines.map((text) => Object.assign(document.createElement("li"), { textContent: text })));
}
at("toggle").addEventListener("click", () => look(true));
setInterval(look, 2000);
look();
</script></html>`;

async function bodyOf(req) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 1_000_000) throw new Error("too big");
    parts.push(part);
  }
  return parts.length ? JSON.parse(Buffer.concat(parts).toString()) : {};
}

function keep(key, text) {
  lines.set(key, text);
  if (lines.size > LINES_MAX) lines.delete(lines.keys().next().value);
}

function hear(path, body) {
  if (path === "/api/ext/me") return { email: "lia.moreira@northwind.example", name: "Lia Moreira" };
  if (path === "/api/ext/preferences") return { consent: { message: "", autoPostMeet: false } };
  if (path === "/api/ext/chat") {
    if (recording) for (const one of body.messages ?? []) keep(one.key, `${one.author} in the chat: ${one.text}`);
    return { recording, kept: recording ? (body.messages ?? []).length : 0 };
  }
  questions += 1;
  if (recording) {
    for (const one of body.turns ?? []) keep(one.key, `${one.speaker} spoke for ${Math.round((one.to - one.from) / 1000)} s`);
    for (const one of body.captions ?? []) keep(one.key, `${one.speaker}: ${one.text}`);
  }
  return { recording, meetingId: recording ? "demo" : null, readCaptions: recording };
}

const server = createServer(async (req, res) => {
  const reply = (status, type, text) => { res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" }); res.end(text); };
  const json = (status, said) => reply(status, "application/json", JSON.stringify(said));
  if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) return json(403, { error: "host" });
  const path = req.url.split("?")[0];
  try {
    if (path.startsWith("/api/ext/")) {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { error: "unauthenticated" });
      return json(200, hear(path, await bodyOf(req)));
    }
    if (path === "/lines") {
      if (req.method === "POST") {
        if (req.headers["sec-fetch-site"] !== "same-origin") return json(403, { error: "origin" });
        recording = !recording;
      }
      return json(200, { recording, questions, lines: [...lines.values()].reverse() });
    }
    return reply(200, "text/html", path === "/conectar-extensao" ? connectPage : homePage);
  } catch {
    return json(400, { error: "bad-request" });
  }
});

server.listen(PORT, "127.0.0.1", () => process.stdout.write(`A stand-in ZumZum is at ${HERE}\n`));
