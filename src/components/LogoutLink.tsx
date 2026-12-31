"use client";

import type { ReactNode } from "react";
import { useLogout } from "./BrowserKeys";

export function LogoutLink({ href, className, role, children }: { href: string; className: string; role?: string; children: ReactNode }) {
  const logout = useLogout(href);
  return (
    <a href={href} className={className} role={role} data-el="sair" onClick={logout}>
      {children}
    </a>
  );
}
