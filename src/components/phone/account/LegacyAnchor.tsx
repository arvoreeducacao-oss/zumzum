"use client";

import { useLegacySettingsAnchor } from "../../SettingsDialog";

export function LegacyAnchor({ segment }: { segment: string | null }) {
  useLegacySettingsAnchor(segment);
  return null;
}
