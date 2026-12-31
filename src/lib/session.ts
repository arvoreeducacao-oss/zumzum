import { headers } from "next/headers";
import { cache } from "react";
import { appSessionTokenId, isPhoneAppSession } from "./app-session";
import { getPool } from "./db";
import { resolveAppUser } from "./http";
import { isPhoneUserAgent } from "./phone-layout";
import type { User } from "./users";

export const getCurrentUser = cache(async (): Promise<User | null> => {
  return resolveAppUser(await headers(), getPool());
});

export async function requireCurrentUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) throw new Error("Sessão sem usuário.");
  return user;
}

export const isAppSession = cache(async (): Promise<boolean> => {
  return appSessionTokenId(await headers()) !== null;
});

export const isPhoneSession = cache(async (): Promise<boolean> => {
  return isPhoneAppSession(await headers());
});

export const isDesktopSession = cache(async (): Promise<boolean> => {
  return (await isAppSession()) && !(await isPhoneSession());
});

export const usesPhoneLayout = cache(async (): Promise<boolean> => {
  return isPhoneUserAgent((await headers()).get("user-agent"));
});
