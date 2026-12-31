"use client";

import { createContext, useContext } from "react";

export const AppRecordsContext = createContext(false);

export function useAppRecords(): boolean {
  return useContext(AppRecordsContext);
}
