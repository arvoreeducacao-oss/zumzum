import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isSafeGuardPath, withoutForgeableHeaders } from "./lib/ext-guard-rules.mjs";
import { languageFrom, LIVE_PATH, runLiveDictation } from "./lib/dictation-live.mjs";
import { upgradeToWebSocket } from "./lib/websocket.mjs";

const guardPort = Number(process.env.EXT_GUARD_PORT) || 3001;
const appDoorPort = Number(process.env.APP_DOOR_PORT) || 3002;
const appPort = Number(process.env.PORT) || 3000;
const dataDirectory = process.env.DATA_DIR?.trim() || path.join(process.cwd(), "data");
const privacyPagePath = path.join(dataDirectory, "privacy.html");

async function servePrivacy(response) {
  let page;
  try {
    page = await readFile(privacyPagePath);
  } catch {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("not found");
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" });
  response.end(page);
}

function forward(request, response) {
  const upstream = http.request(
    {
      host: "127.0.0.1",
      port: appPort,
      method: request.method,
      path: request.url,
      headers: withoutForgeableHeaders(request.headers),
    },
    (answer) => {
      response.writeHead(answer.statusCode || 502, answer.headers);
      answer.pipe(response);
    },
  );
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
    response.end("unavailable");
  });
  request.pipe(upstream);
}

const server = http.createServer((request, response) => {
  if (request.method === "GET" && request.url === "/privacidade") {
    request.resume();
    void servePrivacy(response);
    return;
  }
  if (!isSafeGuardPath(request.url)) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("not found");
    request.resume();
    return;
  }
  forward(request, response);
});

server.on("upgrade", (request, socket) => {
  const authorization = request.headers.authorization;
  if (request.url?.split("?")[0] !== LIVE_PATH || typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    return;
  }
  const client = upgradeToWebSocket(request, socket);
  if (!client) return;
  runLiveDictation({ client, authorization, language: languageFrom(request.url), appOrigin: `http://127.0.0.1:${appPort}` });
});

server.listen(guardPort, "0.0.0.0");

if (process.env.AVEIA_APP_URL?.trim()) {
  http.createServer(forward).listen(appDoorPort, "0.0.0.0");
}
