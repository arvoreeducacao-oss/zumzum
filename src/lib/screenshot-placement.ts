export type MeetingScreenshot = { id: string; at: string; app: string; window: string };

export function screenshotPlace(screenshot: Pick<MeetingScreenshot, "app" | "window">): string {
  return [screenshot.app, screenshot.window].filter(Boolean).join(" · ");
}

export function screenshotUrl(meetingId: string, id: string): string {
  return `/api/meetings/${meetingId}/screenshots/${id}`;
}

export function placeScreenshots<Line extends { at: string }>(lines: Line[], screenshots: MeetingScreenshot[]): Map<number, MeetingScreenshot[]> {
  const placed = new Map<number, MeetingScreenshot[]>();
  for (const screenshot of screenshots) {
    const taken = new Date(screenshot.at).getTime();
    let after = -1;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (line && new Date(line.at).getTime() <= taken) after = index;
      else break;
    }
    placed.set(after, [...(placed.get(after) ?? []), screenshot]);
  }
  return placed;
}
