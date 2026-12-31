import type { Metadata } from "next";
import { PhoneSettings } from "@/components/phone/account/PhoneSettings";
import { SettingsScreen } from "@/components/SettingsScreen";
import { usesPhoneLayout } from "@/lib/session";
import HomePage from "../../page";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Configurações" };

type Props = { params: Promise<{ item?: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function SettingsPage({ params, searchParams }: Props) {
  const { item } = await params;
  if (await usesPhoneLayout()) return <PhoneSettings segments={item} searchParams={searchParams} />;
  return (
    <>
      <HomePage searchParams={Promise.resolve({})} />
      <SettingsScreen segments={item} searchParams={searchParams} overlay={false} />
    </>
  );
}
