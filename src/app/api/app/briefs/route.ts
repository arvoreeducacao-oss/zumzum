import { buildAgendaBriefs } from "@/lib/brief";
import { loadTodayAgenda } from "@/lib/calendar/agenda";
import { calendarSettings } from "@/lib/calendar/settings";
import { appTokenRoute, json } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(async ({ user, pool }) => {
  const agenda = await loadTodayAgenda(pool, user.id, calendarSettings());
  if (agenda.state !== "ready") return json({ state: agenda.state, briefs: {} });
  const briefs = await buildAgendaBriefs(pool, { id: user.id, email: user.email }, agenda.items);
  return json({
    state: agenda.state,
    briefs: Object.fromEntries(
      Object.entries(briefs).map(([eventId, { people, last }]) => [
        eventId,
        {
          attendeeCount: people.length,
          last: last ? { id: last.id, title: last.title, startedAt: last.startedAt, summary: last.summary, peopleCount: last.people.length } : null,
        },
      ]),
    ),
  });
});
