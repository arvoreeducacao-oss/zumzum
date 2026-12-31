import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const CHROME = process.env.CHROME_BIN || "google-chrome";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = { ".html": "text/html", ".json": "application/json", ".png": "image/png", ".ttf": "font/ttf" };
const SIZES = { 1: "1280,800", 2: "1280,800", 3: "1280,800", tile: "440,280" };
const out = resolve(process.argv[2] || "images");
const run = promisify(execFile);

const server = createServer((req, res) => {
  const path = resolve(ROOT, `.${new URL(req.url, "http://localhost").pathname}`);
  if (!path.startsWith(ROOT + sep)) { res.writeHead(404); return res.end(); }
  try {
    const data = readFileSync(path);
    res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));

for (const lang of ["en", "pt_BR"]) {
  mkdirSync(join(out, lang), { recursive: true });
  for (const [shot, size] of Object.entries(SIZES)) {
    const profile = mkdtempSync(join(tmpdir(), "zumzum-art-"));
    const file = join(out, lang, shot === "tile" ? "tile.png" : `screen-${shot}.png`);
    await run(CHROME, ["--headless=new", "--no-sandbox", "--hide-scrollbars", "--force-device-scale-factor=1", "--virtual-time-budget=5000", `--user-data-dir=${profile}`, `--window-size=${size}`, `--screenshot=${file}`, `http://127.0.0.1:${server.address().port}/store/art.html?lang=${lang}&shot=${shot}`], { timeout: 40000 });
    rmSync(profile, { recursive: true, force: true });
    console.log(file);
  }
}
server.close();
