"use client";

import { useSealedTitle } from "./BrowserKeys";

export function SealedTitle({ id, fallback }: { id: string; fallback: string }) {
  const title = useSealedTitle(id);
  return <>{title || fallback}</>;
}
