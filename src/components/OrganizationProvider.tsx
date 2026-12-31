"use client";

import { createContext, useContext } from "react";
import { DEFAULT_ORGANIZATION, type Organization } from "@/lib/organization";

const OrganizationContext = createContext<Organization>(DEFAULT_ORGANIZATION);

export function OrganizationProvider({ organization, children }: { organization: Organization; children: React.ReactNode }) {
  return <OrganizationContext.Provider value={organization}>{children}</OrganizationContext.Provider>;
}

export function useOrganization(): Organization {
  return useContext(OrganizationContext);
}
