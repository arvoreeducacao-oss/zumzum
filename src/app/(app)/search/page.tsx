import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PhoneSearch } from "@/components/phone/search/PhoneSearch";
import { computerSearchHref, searchScopeFrom } from "@/lib/phone-search";
import { requireCurrentUser, usesPhoneLayout } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Busca" };

type SearchPageProps = { searchParams: Promise<{ q?: string | string[]; v?: string | string[] }> };

export default async function SearchPage({ searchParams }: SearchPageProps) {
  const user = await requireCurrentUser();
  if (await usesPhoneLayout()) return <PhoneSearch user={user} />;
  const { q, v } = await searchParams;
  redirect(computerSearchHref(typeof q === "string" ? q.trim() : "", searchScopeFrom(typeof v === "string" ? v : null)));
}
