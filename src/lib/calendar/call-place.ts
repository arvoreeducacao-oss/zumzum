import type { JoinKind } from "./agenda-items";

export const CALL_NAMES: Record<JoinKind, string> = { meet: "Google Meet", zoom: "Zoom", teams: "Microsoft Teams" };

export function callAddress(joinUrl: string): string {
  try {
    const url = new URL(joinUrl);
    return `${url.host}${url.pathname === "/" ? "" : url.pathname}`;
  } catch {
    return joinUrl;
  }
}
