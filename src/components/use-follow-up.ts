"use client";

import { useState } from "react";
import { api, errorMessage } from "@/lib/client-api";

export type FollowUpText = { subject: string; body: string };

export function followUpPlainText(draft: FollowUpText): string {
  return draft.subject ? `${draft.subject}\n\n${draft.body}` : draft.body;
}

export function useFollowUp(meetingId: string) {
  const [draft, setDraft] = useState<FollowUpText | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function write() {
    setBusy(true);
    setError(null);
    try {
      setDraft(await api<FollowUpText>(`/api/meetings/${meetingId}/follow-up`, { body: {} }));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return { draft, busy, error, setError, write };
}
