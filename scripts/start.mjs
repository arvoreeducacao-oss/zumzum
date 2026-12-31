import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pack } from "../extension/pack.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dataDirectory = process.env.DATA_DIR?.trim() || join(process.cwd(), "data");

const packed = pack({ out: join(dataDirectory, "extension") });
if (packed.error) process.stderr.write(`aveia: extensão não empacotada (${packed.error}); o download fica indisponível até AVEIA_EXTENSION_ORIGIN ou AVEIA_PUBLIC_URL ser um endereço https\n`);
else process.stdout.write(`aveia: extensão ${packed.version} empacotada para ${packed.aveia}\n`);

const children = [
  spawn(process.execPath, ["server.js"], { stdio: "inherit" }),
  spawn(process.execPath, [join(here, "ext-guard.mjs")], { stdio: "inherit" }),
];

let stopping = false;
function stopAll(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  process.exitCode = code;
}

for (const child of children) child.on("exit", (code) => stopAll(code === 0 ? 1 : code || 1));
process.on("SIGTERM", () => stopAll(0));
process.on("SIGINT", () => stopAll(0));
