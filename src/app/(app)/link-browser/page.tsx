import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BackIcon } from "@/components/icons";
import { LinkBrowser } from "@/components/LinkBrowser";
import { PhoneLinkBrowser } from "@/components/phone/PhoneLinkBrowser";
import { getPool } from "@/lib/db";
import { endToEndFor } from "@/lib/e2e-keys";
import { countSealedForPhone } from "@/lib/phone-rows";
import { isDesktopSession, isPhoneSession, requireCurrentUser, usesPhoneLayout } from "@/lib/session";

export const dynamic = "force-dynamic";

async function heading(): Promise<string> {
  return (await isPhoneSession()) || (await usesPhoneLayout()) ? "Ligar este celular" : "Ligar este navegador";
}

export async function generateMetadata(): Promise<Metadata> {
  return { title: await heading() };
}

export default async function LinkBrowserPage() {
  const user = await requireCurrentUser();
  if (!endToEndFor(user) || (await isDesktopSession())) notFound();
  if (await usesPhoneLayout()) {
    const viewer = { id: user.id, email: user.email, name: user.name };
    return <PhoneLinkBrowser email={user.email} sealedMeetings={countSealedForPhone(getPool(), viewer, new Date()).catch(() => null)} />;
  }
  return (
    <main className="main">
      <div className="top">
        <Link href="/" className="m-ib only-mobile" data-el="voltar" aria-label="Voltar para o Início">
          <BackIcon />
        </Link>
        <span className="crumb" data-el="caminho">
          <b>{await heading()}</b>
        </span>
        <span className="sp" />
      </div>
      <div className="body">
        <LinkBrowser email={user.email} />
      </div>
    </main>
  );
}
