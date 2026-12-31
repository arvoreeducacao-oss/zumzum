"use client";

import { createContext, useContext } from "react";

export const PhoneScreenContext = createContext(false);

export function useOnPhoneScreen(): boolean {
  return useContext(PhoneScreenContext);
}
