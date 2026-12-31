import Link from "next/link";
import type { ReactNode } from "react";
import type { PhoneIconName } from "../icon-paths";
import { AgentLineIcon, PhoneIcon } from "../PhoneIcon";

type AccountRowProps = { href: string; icon: PhoneIconName | "agent"; label: string; value?: ReactNode; attention?: boolean; dataEl: string };

export function AccountRow({ href, icon, label, value = null, attention = false, dataEl }: AccountRowProps) {
  return (
    <Link href={href} className="ph-op" data-el={dataEl}>
      {icon === "agent" ? <AgentLineIcon /> : <PhoneIcon name={icon} />}
      <span className="ph-grow">{label}</span>
      <em>
        {attention ? (
          <>
            <i className="ph-dot warn" aria-hidden="true" />
            <span className="ph-cut">Falta configurar</span>
          </>
        ) : value ? (
          <span className="ph-cut ph-num">{value}</span>
        ) : null}
        <PhoneIcon name="caret-right" size={14} />
      </em>
    </Link>
  );
}
