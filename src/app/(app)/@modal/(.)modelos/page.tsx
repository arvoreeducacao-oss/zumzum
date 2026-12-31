import { PhoneLayer } from "@/components/phone/account/PhoneLayer";
import { PhoneTemplates } from "@/components/phone/account/PhoneTemplates";
import { TemplatesScreen } from "@/components/TemplatesScreen";
import { usesPhoneLayout } from "@/lib/session";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function TemplatesOverlay({ searchParams }: Props) {
  if (await usesPhoneLayout()) {
    return (
      <PhoneLayer shows="templates">
        <PhoneTemplates searchParams={searchParams} />
      </PhoneLayer>
    );
  }
  return <TemplatesScreen searchParams={searchParams} overlay />;
}
