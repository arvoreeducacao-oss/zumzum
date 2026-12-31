import type { Metadata } from "next";
import { PhoneTemplates } from "@/components/phone/account/PhoneTemplates";
import { TemplatesScreen } from "@/components/TemplatesScreen";
import { usesPhoneLayout } from "@/lib/session";
import HomePage from "../page";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Modelos de nota" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function TemplatesPage({ searchParams }: Props) {
  if (await usesPhoneLayout()) return <PhoneTemplates searchParams={searchParams} />;
  return (
    <>
      <HomePage searchParams={Promise.resolve({})} />
      <TemplatesScreen searchParams={searchParams} overlay={false} />
    </>
  );
}
