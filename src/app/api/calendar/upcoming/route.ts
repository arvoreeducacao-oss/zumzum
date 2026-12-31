import { loadTodayAgenda } from "@/lib/calendar/agenda";
import { calendarSettings } from "@/lib/calendar/settings";
import { appRoute, json } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appRoute(async ({ user, pool }) => {
  const agenda = await loadTodayAgenda(pool, user.id, calendarSettings());
  if (agenda.state !== "ready") return json({ state: agenda.state, items: [] });
  const items = agenda.items
    .filter((item) => item.moment !== "past")
    .map(({ id, title, startsAt, endsAt, joinUrl, joinKind }) => ({ id, title, startsAt, endsAt, joinUrl, joinKind }));
  return json({ state: agenda.state, items });
});
