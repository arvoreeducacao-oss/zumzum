export type NotificationPermissionState = "default" | "granted" | "denied" | "unsupported";

export function asksNotificationPermission(permission: NotificationPermissionState): boolean {
  return permission === "default";
}

export function silenceWarningTitle(secondsLeft: number, pageTitle: string): string {
  return `Ainda está aí? Para em ${secondsLeft} s · ${pageTitle}`;
}
