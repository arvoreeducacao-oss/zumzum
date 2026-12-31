import { Suspense } from "react";
import { BrowserKeysProvider } from "@/components/BrowserKeys";
import { MeetingReminder } from "@/components/MeetingReminder";
import { OrganizationProvider } from "@/components/OrganizationProvider";
import { PhoneShell } from "@/components/phone/PhoneShell";
import { RecorderProvider } from "@/components/RecorderProvider";
import { Sidebar } from "@/components/Sidebar";
import { isAdmin } from "@/lib/admin";
import { readConnection } from "@/lib/calendar/connections";
import { calendarSettings } from "@/lib/calendar/settings";
import { loadCapturePreferences } from "@/lib/capture-preferences";
import { allowedDomains, describeDomains, logoutUrl } from "@/lib/config";
import { getPool } from "@/lib/db";
import { endToEndFor } from "@/lib/e2e-keys";
import { usesElevenLabs } from "@/lib/elevenlabs";
import { initialsOf } from "@/lib/identity";
import { loadSidebar } from "@/lib/meetings";
import { organization } from "@/lib/organization";
import { listPersonalFolders } from "@/lib/personal-folders";
import { getCurrentUser, isAppSession, isPhoneSession, usesPhoneLayout } from "@/lib/session";
import { listDevices } from "@/lib/users";
import "../phone.css";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children, modal }: { children: React.ReactNode; modal: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) {
    const domains = describeDomains(allowedDomains());
    return (
      <main className="body">
        <div className="col narrow">
          <h1>Entre com o Google</h1>
          <p className="muted" style={{ marginTop: 8 }}>
            {domains ? `O ZumZum só abre para contas de ${domains}.` : "O ZumZum só abre para contas da organização."}
          </p>
        </div>
      </main>
    );
  }
  const [app, phone, phoneLayout] = await Promise.all([isAppSession(), isPhoneSession(), usesPhoneLayout()]);
  const desktop = app && !phone;
  const separatesSpeakers = (await usesElevenLabs(getPool(), user.id)) !== null;
  const viewer = { id: user.id, email: user.email };
  const [sidebar, personalFolders] = phoneLayout ? [null, []] : await Promise.all([loadSidebar(getPool(), viewer), listPersonalFolders(getPool(), viewer)]);
  const capture = await loadCapturePreferences(getPool(), user.id);
  const remindsAgenda = !app && capture.agendaReminder && calendarSettings() !== null && (await readConnection(getPool(), user.id)) !== null;
  const appRecords = phoneLayout && capture.autoStart && (await listDevices(getPool(), user.id, "app")).length > 0;
  return (
    <OrganizationProvider organization={organization()}>
    <RecorderProvider
      defaultFolderId={user.defaultFolderId}
      inactivityStopMinutes={capture.inactivityStopMinutes}
      inactivityWarningSeconds={capture.inactivityWarningSeconds}
      consentMessage={capture.consentMessage}
      desktop={desktop}
      separatesSpeakers={separatesSpeakers}
      endToEnd={endToEndFor(user)}
      showsPill={!phoneLayout}
    >
      <BrowserKeysProvider email={user.email} endToEnd={endToEndFor(user) && !desktop} phone={phone || phoneLayout} toolsApp={phone}>
      {sidebar === null ? (
        <PhoneShell remindsAgenda={remindsAgenda} appRecords={appRecords}>
          {children}
          {modal}
        </PhoneShell>
      ) : (
        <div className="app">
          <Suspense fallback={<aside className="side" />}>
            <Sidebar
              userName={user.name}
              userEmail={user.email}
              userInitials={initialsOf(user.name)}
              userAvatarUrl={user.avatarUrl}
              logoutUrl={app ? null : logoutUrl()}
              sharedCount={sidebar.sharedCount}
              folders={sidebar.folders}
              featuredFolderIds={sidebar.featuredFolderIds}
              personalFolders={personalFolders}
              desktop={desktop}
              isAdmin={isAdmin(user.email)}
            />
          </Suspense>
          {children}
        </div>
      )}
      {sidebar === null ? null : modal}
      {remindsAgenda && !phoneLayout ? <MeetingReminder /> : null}
      </BrowserKeysProvider>
    </RecorderProvider>
    </OrganizationProvider>
  );
}
