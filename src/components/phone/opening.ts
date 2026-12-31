import type { PhonePerson } from "@/lib/phone-row";

export type OpeningMeeting = { title: string; startsAt: string; endsAt: string; joinUrl: string; guests: PhonePerson[] | null };
export type OpeningNote = { title: string | null; canShare: boolean };

type Opening = { meeting: OpeningMeeting; note?: undefined } | { note: OpeningNote; meeting?: undefined };

let opening: { href: string; known: Opening } | null = null;

export function openingWith(href: string, known: Opening): void {
  opening = { href, known };
}

export function openingAt(pathname: string): Opening | null {
  return opening?.href === pathname ? opening.known : null;
}
