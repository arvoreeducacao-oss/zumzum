import { randomInt } from "node:crypto";

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

export function newMeetingId(): string {
  let id = "";
  for (let index = 0; index < 14; index += 1) {
    id += ALPHABET[randomInt(ALPHABET.length)];
  }
  return id;
}

export function isMeetingId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9]{8,24}$/.test(value);
}
