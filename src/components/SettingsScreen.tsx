import { headers } from "next/headers";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { aiKeyNeedsAttention, aiKeySettingsStatus } from "@/lib/ai-key-labels";
import { canSeeUsage } from "@/lib/admin";
import { loadAiKeyStatus } from "@/lib/ai-keys";
import { assetPath, currentAppRelease, downloadOptions } from "@/lib/app-releases";
import { listAssistantEntries } from "@/lib/assistant-token-handlers";
import { readConnection } from "@/lib/calendar/connections";
import { CALENDAR_PROBLEMS } from "@/lib/calendar/problems";
import { calendarSettings } from "@/lib/calendar/settings";
import { loadCapturePreferences } from "@/lib/capture-preferences";
import { extensionOrigin, logoutUrl, primaryPublicUrlFromHeaders, publicBaseUrlFromHeaders } from "@/lib/config";
import { getPool } from "@/lib/db";
import { endToEndFor } from "@/lib/e2e-keys";
import { elevenLabsSettings } from "@/lib/elevenlabs";
import { pickInstallOption } from "@/lib/extension-install";
import { countLabel } from "@/lib/format";
import { granolaSealKey } from "@/lib/granola/auth";
import { countGranolaCopies, loadGranolaImport } from "@/lib/granola/imports";
import { GRANOLA_UNAVAILABLE } from "@/lib/granola/service";
import { initialsOf } from "@/lib/identity";
import { loadSidebar } from "@/lib/meetings";
import { phonePlatform, SHORTCUT_TOKEN_LABEL } from "@/lib/phone-recording";
import { loadPreferences } from "@/lib/preferences";
import { isAppSession, isDesktopSession, requireCurrentUser } from "@/lib/session";
import { locateSettings, type SettingsItemSlug } from "@/lib/settings-items";
import { loadUsageSummary } from "@/lib/usage/summary";
import { ALIAS_LIMITS, listUserAliases } from "@/lib/user-aliases";
import type { User } from "@/lib/users";
import { listDevices } from "@/lib/users";
import { AiKeySettings } from "./AiKeySettings";
import { AliasSettings } from "./AliasSettings";
import { BrowserList } from "./BrowserList";
import { CalendarConnection } from "./CalendarConnection";
import { ConnectAssistant } from "./ConnectAssistant";
import { ConnectDesktop } from "./ConnectDesktop";
import { ConnectExtension } from "./ConnectExtension";
import { ConnectPhone } from "./ConnectPhone";
import { DesktopApp, DesktopAppStatus } from "./DesktopApp";
import { GranolaConnection } from "./GranolaConnection";
import { SettingsDialog, type SettingsStatus } from "./SettingsDialog";
import { UsageReport } from "./UsageReport";
import {
  AccountSummary,
  AgendaReminderSetting,
  ConsentSetting,
  DefaultTeamSetting,
  MeetingDetectionSetting,
  RecurringTeamSetting,
  StopAfterSilenceSetting,
  TranscriberSetting,
} from "./SettingsSections";

export type SettingsParams = Record<string, string | string[] | undefined>;

async function serverUrl(): Promise<string> {
  return publicBaseUrlFromHeaders(await headers(), "http://localhost:3000");
}

type Pane = { status: SettingsStatus | null; content: ReactNode };

export async function settingsPane(item: SettingsItemSlug, user: User, params: SettingsParams): Promise<Pane> {
  const pool = getPool();
  const problem = typeof params.erro === "string" ? params.erro : null;
  switch (item) {
    case "voce": {
      const aliases = await listUserAliases(pool, user.id);
      const app = await isAppSession();
      return {
        status: null,
        content: (
          <>
            <AccountSummary name={user.name} email={user.email} initials={initialsOf(user.name)} avatarUrl={user.avatarUrl} logoutUrl={app ? null : logoutUrl()} />
            <AliasSettings initial={aliases} aliasChars={ALIAS_LIMITS.chars} maxAliases={ALIAS_LIMITS.perUser} />
          </>
        ),
      };
    }
    case "gravacao": {
      const elevenLabsAvailable = elevenLabsSettings() !== null;
      const [stored, capture] = await Promise.all([loadPreferences(pool, user.id), loadCapturePreferences(pool, user.id)]);
      return {
        status: null,
        content: (
          <>
            <TranscriberSetting initial={elevenLabsAvailable ? stored.transcriber : "server"} elevenLabsAvailable={elevenLabsAvailable} />
            <StopAfterSilenceSetting initial={capture} />
          </>
        ),
      };
    }
    case "aviso":
      return {
        status: null,
        content: <ConsentSetting initial={await loadCapturePreferences(pool, user.id)} />,
      };
    case "compartilhar": {
      const [sidebar, capture] = await Promise.all([loadSidebar(pool, { id: user.id, email: user.email }), loadCapturePreferences(pool, user.id)]);
      const teams = sidebar.folders.filter((folder) => folder.isMember).map((folder) => ({ id: folder.id, name: folder.name }));
      return {
        status: null,
        content: (
          <>
            <DefaultTeamSetting teams={teams} initial={teams.some((team) => team.id === user.defaultFolderId) ? user.defaultFolderId : null} />
            <RecurringTeamSetting initial={capture} />
          </>
        ),
      };
    }
    case "agenda": {
      const available = calendarSettings() !== null;
      const [connection, capture] = await Promise.all([available ? readConnection(pool, user.id) : null, loadCapturePreferences(pool, user.id)]);
      const calendarProblem = problem ? CALENDAR_PROBLEMS[problem] : undefined;
      return {
        status: connection ? { label: "Conectada", on: true } : { label: available ? "Não conectada" : "Indisponível", on: false },
        content: (
          <>
            {calendarProblem ? (
              <p className="notice r" role="alert" data-el="agenda-erro">
                <span>{calendarProblem}</span>
              </p>
            ) : null}
            {available ? (
              <CalendarConnection googleEmail={connection?.googleEmail ?? null} hasPhoto={user.avatarUrl !== null} />
            ) : (
              <p className="notice i" data-el="agenda-indisponivel">
                <span>{CALENDAR_PROBLEMS.indisponivel}</span>
              </p>
            )}
            <AgendaReminderSetting initial={capture} />
          </>
        ),
      };
    }
    case "extensao": {
      const requestHeaders = await headers();
      const devices = await listDevices(pool, user.id);
      const status = devices.length > 0 ? { label: "Conectada", on: true } : { label: "Não conectada", on: false };
      const currentBase = publicBaseUrlFromHeaders(requestHeaders, "http://localhost:3000");
      const extensionBase = extensionOrigin() || currentBase;
      if (await isAppSession()) {
        return {
          status,
          content: (
            <p className="notice g" data-el="extensao-no-navegador">
              <span>A extensão se instala no navegador. Abra esta página nele para instalar e conectar.</span>
              <a className="btn sm" href={`${extensionBase}/configuracoes/extensao`}>
                Abrir no navegador
              </a>
            </p>
          ),
        };
      }
      const install = pickInstallOption(requestHeaders.get("user-agent"), process.env.AVEIA_EXTENSION_URL);
      const olderAddress = extensionBase !== currentBase ? extensionBase : null;
      if (olderAddress && install?.kind !== "chrome-store")
        return {
          status,
          content: (
            <p className="notice g" data-el="extensao-em-outro-endereco">
              <span>A extensão se conecta pelo endereço {new URL(extensionBase).host}. Abra esta página nele para instalar e conectar.</span>
              <a className="btn sm" href={`${extensionBase}/configuracoes/extensao`}>
                Abrir em {new URL(extensionBase).host}
              </a>
            </p>
          ),
        };
      return {
        status,
        content: <ConnectExtension initialDevices={devices} email={user.email} install={install} address={currentBase} olderAddress={olderAddress} />,
      };
    }
    case "app": {
      const [allApps, release, capture] = await Promise.all([listDevices(pool, user.id, "app"), currentAppRelease(), loadCapturePreferences(pool, user.id)]);
      const apps = allApps.filter((app) => app.label !== SHORTCUT_TOKEN_LABEL);
      if (params.conectar === "1")
        return {
          status: { label: "Conectando", on: false },
          content: <ConnectDesktop serverUrl={await serverUrl()} />,
        };
      return {
        status: apps.length > 0 ? { label: "Conectado", on: true } : { label: release ? "Não conectado" : "Indisponível", on: false },
        content: (
          <>
            <DesktopAppStatus connectedCount={apps.length} />
            <MeetingDetectionSetting initial={capture} />
            <DesktopApp
              version={release?.version ?? null}
              options={downloadOptions(release).map((option) => ({
                ...option,
                href: release ? assetPath(release.version, option.name) : "#",
              }))}
              serverTranscribes={elevenLabsSettings() !== null}
            />
          </>
        ),
      };
    }
    case "browsers": {
      if (!endToEndFor(user) || (await isDesktopSession())) notFound();
      return { status: null, content: <BrowserList /> };
    }
    case "celular": {
      const shortcuts = (await listDevices(pool, user.id, "app")).filter((app) => app.label === SHORTCUT_TOKEN_LABEL);
      return {
        status: shortcuts.length > 0 ? { label: "Atalho do iPhone ligado", on: true } : null,
        content: (
          <ConnectPhone
            initialShortcuts={shortcuts}
            serverUrl={await serverUrl()}
            platform={phonePlatform((await headers()).get("user-agent") ?? "")}
            problem={problem}
          />
        ),
      };
    }
    case "assistente": {
      const tokens = await listAssistantEntries(pool, user.id);
      return {
        status:
          tokens.length > 0
            ? {
                label: countLabel(tokens.length, "conectado", "conectados"),
                on: true,
              }
            : { label: "Nenhum conectado", on: false },
        content: <ConnectAssistant initialTokens={tokens} endpoint={`${primaryPublicUrlFromHeaders(await headers(), "http://localhost:3000")}/api/mcp`} />,
      };
    }
    case "chave-de-ia": {
      const aiKey = await loadAiKeyStatus(pool, user.id);
      return {
        status: aiKeySettingsStatus(aiKey),
        content: <AiKeySettings initial={aiKey} />,
      };
    }
    case "granola": {
      const granola = await loadGranolaImport(pool, user.id);
      const counts = granola?.state === "done" ? await countGranolaCopies(pool, user.id) : null;
      const granolaProblem = problem?.startsWith("granola-") ? problem : null;
      return {
        status: null,
        content: (
          <GranolaConnection
            initial={{
              import: granola
                ? {
                    ...granola,
                    finishedAt: granola.finishedAt?.toISOString() ?? null,
                  }
                : null,
              counts,
            }}
            available={granolaSealKey() !== null && granolaProblem !== "granola-indisponivel"}
            problem={granolaProblem}
            unavailableText={GRANOLA_UNAVAILABLE}
          />
        ),
      };
    }
    case "uso": {
      if (!canSeeUsage(user.email)) notFound();
      return {
        status: null,
        content: <UsageReport summary={await loadUsageSummary(pool)} />,
      };
    }
  }
}

export async function SettingsScreen({ segments, searchParams, overlay }: { segments: string[] | undefined; searchParams: Promise<SettingsParams>; overlay: boolean }) {
  const location = locateSettings(segments);
  if (!location) notFound();
  const user = await requireCurrentUser();
  const params = await searchParams;
  const [pane, aiKey] = await Promise.all([settingsPane(location.item, user, params), loadAiKeyStatus(getPool(), user.id)]);
  return (
    <SettingsDialog
      item={location.item}
      status={pane.status}
      explicit={location.explicit}
      legacySegment={location.legacySegment}
      overlay={overlay}
      attention={aiKeyNeedsAttention(aiKey) ? ["chave-de-ia"] : []}
      showsAdmin={canSeeUsage(user.email)}
      hiddenItems={endToEndFor(user) && !(await isDesktopSession()) ? [] : ["browsers"]}
      user={{
        name: user.name,
        email: user.email,
        initials: initialsOf(user.name),
        avatarUrl: user.avatarUrl,
      }}
    >
      {pane.content}
    </SettingsDialog>
  );
}
