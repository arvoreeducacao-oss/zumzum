import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const SHOTS = process.env.SHOTS_DIR || "";
const x = (...args) => execFileSync("xdotool", args, { encoding: "utf8" }).trim();

export function screenshot(name) {
  if (!SHOTS) return;
  if (!existsSync(SHOTS)) mkdirSync(SHOTS, { recursive: true });
  try { execFileSync("import", ["-window", "root", join(SHOTS, `${name}.png`)], { timeout: 10000 }); } catch {}
}

export async function answerPrompt(answer, name) {
  await sleep(2500);
  screenshot(name);
  if (answer === "deny") x("key", "Escape");
  else x("key", "Tab", "Return");
  await sleep(700);
  screenshot(`${name}-after`);
}
