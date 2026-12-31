import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PhoneAgenda } from "@/components/phone/agenda/PhoneAgenda";
import { requireCurrentUser, usesPhoneLayout } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Agenda" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AgendaPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const problem = typeof params.erro === "string" ? params.erro : null;
  if (await usesPhoneLayout()) return <PhoneAgenda user={await requireCurrentUser()} problem={problem} />;
  redirect(`/configuracoes/agenda${problem ? `?erro=${encodeURIComponent(problem)}` : ""}`);
}
