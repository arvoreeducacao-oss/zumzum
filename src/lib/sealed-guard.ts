import type { Db } from "./db";
import { endToEndFor } from "./e2e-keys";
import { HttpError } from "./errors";

export const SEALED_ONLY_MESSAGE = "A sua conta só grava com criptografia. Abra o ZumZum de novo e confira a chave deste computador em Configurações.";

export function sealedOnlyRefusal(): HttpError {
  return new HttpError(409, "e2e-required", SEALED_ONLY_MESSAGE);
}

export function refuseOpenRecording(user: { email: string }): void {
  if (endToEndFor(user)) throw sealedOnlyRefusal();
}

export async function isSealedMeeting(db: Db, meetingId: string): Promise<boolean> {
  const found = await db.query(
    "SELECT 1 FROM meeting_e2e WHERE meeting_id = $1 UNION ALL SELECT 1 FROM web_sealed_parts WHERE meeting_id = $1 LIMIT 1",
    [meetingId],
  );
  return (found.rowCount ?? 0) > 0;
}

export async function refuseSealed(db: Db, meetingId: string): Promise<void> {
  if (await isSealedMeeting(db, meetingId)) {
    throw new HttpError(409, "sealed", "Esta reunião é cifrada no app. Abra no app do computador para mudar.");
  }
}
