import Link from "next/link";
import { PHONE_SEARCH_PATH } from "@/lib/phone-search";
import { PhoneIcon } from "./PhoneIcon";

export const PHONE_ACCOUNT_HREF = "/configuracoes";

export function PhoneHomeHeader({ name, initials, avatarUrl }: { name: string; initials: string; avatarUrl: string | null }) {
  return (
    <header className="ph-top">
      <h1>Reuniões</h1>
      <div className="ph-duo ph-glass">
        <Link href={PHONE_SEARCH_PATH} className="ph-hit" aria-label="Buscar" data-el="buscar">
          <PhoneIcon name="magnifying-glass" />
        </Link>
        <Link href={PHONE_ACCOUNT_HREF} className="ph-hit" aria-label={`Conta de ${name}`} data-el="conta">
          <span className="ph-me" aria-hidden="true">
            {initials}
            {avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={avatarUrl} alt="" decoding="async" referrerPolicy="no-referrer" />
            ) : null}
          </span>
        </Link>
      </div>
    </header>
  );
}
