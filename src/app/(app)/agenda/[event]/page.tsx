import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { MeetingPrepView } from "@/components/MeetingPrepView";
import { PhonePrep } from "@/components/phone/agenda/PhonePrep";
import { PhonePrepFailed } from "@/components/phone/agenda/PhonePrepFailed";
import { getPool } from "@/lib/db";
import { loadMeetingPrep } from "@/lib/meeting-prep";
import { requireCurrentUser, usesPhoneLayout } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Reunião" };

export default async function MeetingPrepPage({ params }: { params: Promise<{ event: string }> }) {
  const user = await requireCurrentUser();
  const [{ event: eventId }, phoneLayout] = await Promise.all([params, usesPhoneLayout()]);
  const now = new Date();
  const prep = await loadMeetingPrep(getPool(), user, eventId, now);
  if (prep.state === "recorded") redirect(`/n/${prep.meetingId}`);
  if (prep.state === "disconnected") redirect(phoneLayout ? "/agenda" : "/configuracoes/agenda");
  if (prep.state === "failed") {
    if (phoneLayout) return <PhonePrepFailed />;
    return (
      <main className="main">
        <div className="top">
          <span className="crumb" data-el="caminho">
            <Link href="/">Próximas reuniões</Link>
          </span>
        </div>
        <div className="body">
          <div className="col note">
            <p className="agenda-empty" role="status" data-el="agenda-falhou">
              Não consegui ler sua agenda agora. Recarregue a página em um minuto.
            </p>
          </div>
        </div>
      </main>
    );
  }
  if (prep.state !== "ready") notFound();
  if (phoneLayout) {
    return (
      <PhonePrep
        event={prep.event}
        participants={prep.participants}
        teams={prep.teams}
        initialOnEnd={prep.onEnd}
        initialFolders={prep.folders}
        initialNotes={prep.notes}
        appRecords={prep.appConnected && prep.autoStart}
        serverNow={now.toISOString()}
      />
    );
  }

  return (
    <MeetingPrepView
      event={prep.event}
      whenLabel={prep.whenLabel}
      participants={prep.participants}
      teams={prep.teams}
      initialOnEnd={prep.onEnd}
      initialFolders={prep.folders}
      initialNotes={prep.notes}
      appRecords={prep.appConnected && prep.autoStart}
      serverNow={now.toISOString()}
    />
  );
}
