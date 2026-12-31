import Link from "next/link";
import { canSeeUsage, isAdmin } from "@/lib/admin";
import { aiKeyNeedsAttention } from "@/lib/ai-key-labels";
import { loadAiKeyStatus } from "@/lib/ai-keys";
import { listBrowsers } from "@/lib/browser-devices";
import { readConnection } from "@/lib/calendar/connections";
import { calendarSettings } from "@/lib/calendar/settings";
import { getPool } from "@/lib/db";
import { endToEndFor } from "@/lib/e2e-keys";
import { initialsOf } from "@/lib/identity";
import { loadSidebar } from "@/lib/meetings";
import { SHORTCUT_TOKEN_LABEL } from "@/lib/phone-recording";
import { lastSeenLabel, phoneSettingsLabel } from "@/lib/phone-settings";
import { settingsHref } from "@/lib/settings-items";
import type { User } from "@/lib/users";
import { listDevices } from "@/lib/users";
import { PhoneBack } from "../note/NoteTopBar";
import { OfflineLine } from "../OfflineLine";
import { PhoneIcon } from "../PhoneIcon";
import { AccountRow } from "./AccountRow";
import { DeviceRows } from "./DeviceRows";
import { LegacyAnchor } from "./LegacyAnchor";

export async function PhoneAccount({ user, legacySegment }: { user: User; legacySegment: string | null }) {
  const pool = getPool();
  const viewer = { id: user.id, email: user.email };
  const now = new Date();
  const sealed = endToEndFor(user);
  const [appTokens, extensions, browsers, connection, sidebar, aiKey] = await Promise.all([
    listDevices(pool, user.id, "app"),
    listDevices(pool, user.id),
    sealed ? listBrowsers(pool, user.id, null) : [],
    calendarSettings() ? readConnection(pool, user.id) : null,
    loadSidebar(pool, viewer),
    loadAiKeyStatus(pool, user.id),
  ]);
  const apps = appTokens.filter((token) => token.label !== SHORTCUT_TOKEN_LABEL);
  const seen = lastSeenLabel(
    apps.map((app) => app.lastUsedAt),
    now,
  );
  const defaultTeam = sidebar.folders.find((folder) => folder.isMember && folder.id === user.defaultFolderId);
  return (
    <main className="ph-page ph-push ph-account" data-el="conta">
      <LegacyAnchor segment={legacySegment} />
      <header className="ph-nav">
        <PhoneBack href="/" label="Voltar" />
      </header>
      <Link href={settingsHref("voce")} className="ph-owner" data-el="nav-voce">
        <span className="ph-p" aria-hidden="true">
          {initialsOf(user.name)}
          {user.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={user.avatarUrl} alt="" decoding="async" referrerPolicy="no-referrer" />
          ) : null}
        </span>
        <span className="ph-grow">
          <h1>{user.name}</h1>
          <span className="ph-cut">{user.email}</span>
        </span>
        <PhoneIcon name="caret-right" size={14} />
      </Link>
      <OfflineLine />
      <section className="ph-group-box" aria-label="Suas reuniões">
        <AccountRow href="/tarefas" icon="check-square" label="Suas tarefas" dataEl="nav-tarefas" />
        <AccountRow href="/lixeira" icon="trash" label="Lixeira" dataEl="nav-lixeira" />
      </section>
      <h2 className="ph-sec">Aparelhos</h2>
      <section className="ph-group-box" aria-label="Aparelhos">
        <AccountRow href={settingsHref("app")} icon="laptop" label={phoneSettingsLabel("app")} value={seen ?? (apps.length > 0 ? "Conectado" : "Não conectado")} dataEl="nav-app" />
        {sealed ? <DeviceRows linkedBrowsers={browsers.length} /> : null}
        <AccountRow href={settingsHref("extensao")} icon="puzzle-piece" label={phoneSettingsLabel("extensao")} value={extensions.length > 0 ? "Conectada" : null} dataEl="nav-extensao" />
        <AccountRow href={settingsHref("celular")} icon="microphone" label={phoneSettingsLabel("celular")} value={appTokens.length > apps.length ? "Ligado" : null} dataEl="nav-celular" />
      </section>
      <h2 className="ph-sec">Reuniões</h2>
      <section className="ph-group-box" aria-label="Reuniões">
        <AccountRow href={settingsHref("agenda")} icon="calendar-blank" label={phoneSettingsLabel("agenda")} value={connection ? "Ligada" : null} dataEl="nav-agenda" />
        <AccountRow href={settingsHref("gravacao")} icon="sliders-horizontal" label={phoneSettingsLabel("gravacao")} dataEl="nav-gravacao" />
        <AccountRow
          href={settingsHref("compartilhar")}
          icon={defaultTeam ? "users-three" : "lock"}
          label={phoneSettingsLabel("compartilhar")}
          value={defaultTeam?.name ?? "Só você"}
          dataEl="nav-compartilhar"
        />
        <AccountRow href={settingsHref("aviso")} icon="chat-circle-text" label={phoneSettingsLabel("aviso")} dataEl="nav-aviso" />
        <AccountRow href="/modelos" icon="file-text" label="Modelos de nota" dataEl="nav-modelos" />
        <AccountRow href="/ditado" icon="text-aa" label="Ditado" dataEl="nav-ditado" />
        {isAdmin(user.email) ? <AccountRow href="/times" icon="users-three" label="Times" value={sidebar.folders.length > 0 ? `${sidebar.folders.length}` : null} dataEl="nav-times" /> : null}
      </section>
      <h2 className="ph-sec">Mais</h2>
      <section className="ph-group-box" aria-label="Mais">
        <AccountRow href={settingsHref("assistente")} icon="agent" label={phoneSettingsLabel("assistente")} dataEl="nav-assistente" />
        <AccountRow href={settingsHref("chave-de-ia")} icon="key" label={phoneSettingsLabel("chave-de-ia")} attention={aiKeyNeedsAttention(aiKey)} dataEl="nav-chave-de-ia" />
        <AccountRow href={settingsHref("granola")} icon="copy" label={phoneSettingsLabel("granola")} dataEl="nav-granola" />
        {canSeeUsage(user.email) ? <AccountRow href={settingsHref("uso")} icon="chart-bar" label={phoneSettingsLabel("uso")} dataEl="nav-uso" /> : null}
        <AccountRow href="/?tour=1" icon="question" label="Como o ZumZum funciona" dataEl="nav-tour" />
      </section>
    </main>
  );
}
