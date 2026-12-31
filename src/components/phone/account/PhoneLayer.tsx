"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { isSettingsPath } from "@/lib/settings-items";

const LAYERS = {
  settings: isSettingsPath,
  templates: (pathname: string) => pathname === "/modelos",
};

export function PhoneLayer({ shows, children }: { shows: keyof typeof LAYERS; children: ReactNode }) {
  const pathname = usePathname();
  return LAYERS[shows](pathname) ? <div className="ph-layer">{children}</div> : null;
}
