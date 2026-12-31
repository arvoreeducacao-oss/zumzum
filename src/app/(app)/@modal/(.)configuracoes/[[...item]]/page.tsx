import { PhoneLayer } from "@/components/phone/account/PhoneLayer";
import { PhoneSettings } from "@/components/phone/account/PhoneSettings";
import { SettingsScreen } from "@/components/SettingsScreen";
import { usesPhoneLayout } from "@/lib/session";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ item?: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function SettingsOverlay({ params, searchParams }: Props) {
  const { item } = await params;
  if (await usesPhoneLayout()) {
    return (
      <PhoneLayer shows="settings">
        <PhoneSettings segments={item} searchParams={searchParams} />
      </PhoneLayer>
    );
  }
  return <SettingsScreen segments={item} searchParams={searchParams} overlay />;
}
