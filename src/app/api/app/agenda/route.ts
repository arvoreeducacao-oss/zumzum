import { agendaDay, agendaDayOffset, loadAgendaForDay, loadFullDay } from "@/lib/calendar/agenda";
import { calendarSettings } from "@/lib/calendar/settings";
import { photosByEmail } from "@/lib/directory";
import { extRoute, json } from "@/lib/http";
import { faceOf } from "@/lib/faces";
import { agendaParticipants } from "@/lib/meeting-participants";

export const dynamic = "force-dynamic";

export const GET = extRoute(async ({ request, user, pool }) => {
  const searchParams = new URL(request.url).searchParams;
  if (searchParams.get("todas") === "1") {
    const day = await loadFullDay(pool, user.id, calendarSettings());
    if (day.state === "unavailable" || day.state === "disconnected") return json({ state: day.state, items: [] });
    if (day.state === "failed") return json({ state: day.state, googleEmail: day.googleEmail, items: [] });
    return json({ state: day.state, googleEmail: day.googleEmail, allCalendars: day.allCalendars, items: day.items });
  }
  const now = new Date();
  const offset = agendaDayOffset(searchParams.get("dia") ?? "");
  const agenda = await loadAgendaForDay(pool, user.id, calendarSettings(), agendaDay(now, offset), now);
  if (agenda.state === "unavailable" || agenda.state === "disconnected") return json({ state: agenda.state, items: [] });
  if (agenda.state === "failed") return json({ state: agenda.state, googleEmail: agenda.googleEmail, items: [] });
  const viewer = { name: user.name, email: user.email, avatarUrl: user.avatarUrl };
  const photos = await photosByEmail(pool, [user.email, ...agenda.items.flatMap((item) => item.attendees.map((person) => person.email))]);
  const items = agenda.items.map(({ id, title, startsAt, endsAt, joinUrl, joinKind, others, moment, attendees }) => ({
    id,
    title,
    startsAt,
    endsAt,
    joinUrl,
    joinKind,
    others,
    moment,
    face: faceOf(agendaParticipants(attendees, viewer, photos)),
  }));
  return json({ state: agenda.state, googleEmail: agenda.googleEmail, offset, items });
}, "app");
