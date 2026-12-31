"use client";

import { usePathname } from "next/navigation";
import { PHONE_SEARCH_PATH } from "@/lib/phone-search";
import { PhonePrepSkeleton } from "./agenda/PhonePrepSkeleton";
import { openingAt } from "./opening";
import { PhoneAccountSkeleton, PhoneAgendaSkeleton, PhoneHomeSkeleton, PhonePanePageSkeleton, PhoneNoteSkeleton, PhonePlaceSkeleton, PhoneSearchSkeleton, PhoneTasksSkeleton } from "./PhoneSkeleton";

const PLACE = /^\/(pastas|times)\/./;
const PREP = /^\/agenda\/./;
const NOTE = /^\/n\/./;
const PANES: Record<string, string> = { "/modelos": "Modelos de nota", "/ditado": "Ditado", "/times": "Times" };

export function PhoneRouteSkeleton() {
  const pathname = usePathname();
  if (pathname === "/") return <PhoneHomeSkeleton />;
  if (pathname === PHONE_SEARCH_PATH) return <PhoneSearchSkeleton />;
  if (pathname === "/agenda") return <PhoneAgendaSkeleton />;
  if (pathname === "/tarefas") return <PhoneTasksSkeleton />;
  if (pathname === "/configuracoes") return <PhoneAccountSkeleton />;
  if (pathname === "/lixeira") return <PhonePlaceSkeleton back="/configuracoes" />;
  const pane = PANES[pathname];
  if (pane) return <PhonePanePageSkeleton title={pane} />;
  if (PREP.test(pathname)) return <PhonePrepSkeleton meeting={openingAt(pathname)?.meeting ?? null} />;
  if (NOTE.test(pathname)) return <PhoneNoteSkeleton note={openingAt(pathname)?.note ?? null} />;
  if (PLACE.test(pathname)) return <PhonePlaceSkeleton />;
  return <main className="ph-page" aria-busy="true" data-el="carregando" />;
}
