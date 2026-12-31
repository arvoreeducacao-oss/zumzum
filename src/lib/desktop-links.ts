export const DESKTOP_LINKS = {
  record: "aveia-desktop://record",
  stop: "aveia-desktop://stop",
  settings: "aveia-desktop://settings",
} as const;

export function askDesktopApp(link: (typeof DESKTOP_LINKS)[keyof typeof DESKTOP_LINKS]): void {
  window.location.href = link;
}
