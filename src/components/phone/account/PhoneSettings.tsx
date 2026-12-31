import { notFound } from "next/navigation";
import { Suspense } from "react";
import { phoneSettingsLabel } from "@/lib/phone-settings";
import { requireCurrentUser } from "@/lib/session";
import { locateSettings, type SettingsItemSlug, settingsItem } from "@/lib/settings-items";
import type { User } from "@/lib/users";
import { type SettingsParams, settingsPane } from "../../SettingsScreen";
import { PhoneAccountSkeleton, PhonePaneSkeleton } from "../PhoneSkeleton";
import { PhoneAccount } from "./PhoneAccount";
import { PhonePane, PhonePaneStatus } from "./PhonePane";

async function PaneContent({ item, user, searchParams }: { item: SettingsItemSlug; user: User; searchParams: Promise<SettingsParams> }) {
  const { status, content } = await settingsPane(item, user, await searchParams);
  return (
    <>
      {status ? <PhonePaneStatus {...status} /> : null}
      {content}
    </>
  );
}

export async function PhoneSettings({ segments, searchParams }: { segments: string[] | undefined; searchParams: Promise<SettingsParams> }) {
  const location = locateSettings(segments);
  if (!location) notFound();
  const user = await requireCurrentUser();
  if (!location.explicit) {
    return (
      <Suspense fallback={<PhoneAccountSkeleton />}>
        <PhoneAccount user={user} legacySegment={location.legacySegment} />
      </Suspense>
    );
  }
  const { item, legacySegment } = location;
  return (
    <PhonePane key={item} title={phoneSettingsLabel(item)} description={settingsItem(item).description} dataEl={`painel-${item}`} legacySegment={legacySegment}>
      <Suspense fallback={<PhonePaneSkeleton />}>
        <PaneContent item={item} user={user} searchParams={searchParams} />
      </Suspense>
    </PhonePane>
  );
}
