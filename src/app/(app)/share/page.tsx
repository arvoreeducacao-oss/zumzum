import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SharedAudio } from "@/components/phone/SharedAudio";
import { requireCurrentUser, usesPhoneLayout } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Áudio compartilhado" };

export default async function SharePage() {
  await requireCurrentUser();
  if (!(await usesPhoneLayout())) redirect("/");
  return <SharedAudio />;
}
