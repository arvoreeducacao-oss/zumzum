export const STAGE_PARAM = "view";
export const STAGE_VALUE = "recording";

let openedHere = false;

function stageUrl(open: boolean): string {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set(STAGE_PARAM, STAGE_VALUE);
  else url.searchParams.delete(STAGE_PARAM);
  return `${url.pathname}${url.search}${url.hash}`;
}

export function isStageOpen(): boolean {
  return new URLSearchParams(window.location.search).get(STAGE_PARAM) === STAGE_VALUE;
}

export function openStage(): void {
  if (isStageOpen()) return;
  openedHere = true;
  window.history.pushState(null, "", stageUrl(true));
}

export function closeStage(): void {
  if (!isStageOpen()) return;
  if (openedHere) window.history.back();
  else window.history.replaceState(null, "", stageUrl(false));
}
