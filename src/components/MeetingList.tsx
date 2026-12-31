import Link from "next/link";
import type { MeetingViewer } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { participantNames, withoutViewer } from "@/lib/faces";
import { clockTime, dayKey, dayLabel, durationLabel } from "@/lib/format";
import { meetingAccess, type MeetingAccessKind } from "@/lib/meeting-access";
import { viewerSharesItem } from "@/lib/meeting-list-view";
import { rowAccessesOf } from "@/lib/meeting-row-access";
import type { MeetingListItem } from "@/lib/meetings";
import { sealedTitle } from "@/lib/sealed-view";
import { summaryNowCopy, summaryProgress } from "@/lib/summary-progress";
import { GroupFace, LeadFace } from "./GroupFace";
import { LinkIcon, LockIcon, PeopleIcon } from "./icons";
import { MeetingRowMenu } from "./MeetingRowMenu";
import { SealedTitle } from "./SealedTitle";
import { ThermometerDot } from "./ThermometerBlock";

const ACCESS_ICONS: Record<MeetingAccessKind, () => React.ReactElement> = {
  private: () => <LockIcon />,
  team: () => <PeopleIcon />,
  people: () => <PeopleIcon />,
  link: () => <LinkIcon />,
};

type MeetingListProps = { items: MeetingListItem[]; viewer: MeetingViewer; now: Date; actions?: boolean };

export async function MeetingList({ items, viewer, now, actions = true }: MeetingListProps) {
  const accesses = await rowAccessesOf(getPool(), items, viewer);
  const groups: { key: string; label: string; items: MeetingListItem[] }[] = [];
  for (const item of items) {
    const key = dayKey(item.startedAt);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label: dayLabel(item.startedAt, now), items: [item] });
  }
  return (
    <div className="notes-days" data-el="reunioes">
      {groups.map((group) => (
        <section key={group.key} className="notes-day" aria-label={group.label}>
          <h3>{group.label}</h3>
          {group.items.map((item) => {
            const access = accesses.get(item.id) ?? meetingAccess(item.visibility, item.folderName);
            const AccessIcon = ACCESS_ICONS[access.kind];
            const others = withoutViewer(item.participants);
            const face = others.length > 0 ? others : item.participants;
            const status = item.state === "recording" ? "Gravando agora" : item.state === "summarizing" ? summaryNowCopy(summaryProgress(item)).title : null;
            return (
              <div key={item.id} className="note-row">
                <Link href={`/n/${item.id}`} className="note-link" data-el="reuniao-linha">
                  <GroupFace people={face} />
                  <LeadFace people={face} />
                  <span className="t">
                    <span className="tl">
                      {item.sealed ? (
                        <span className="sealed-lock" aria-label="Abre só no app do computador" data-el="cifrada">
                          <LockIcon size={14} />
                        </span>
                      ) : null}
                      <span className="tt">{item.sealed ? <SealedTitle id={item.id} fallback={sealedTitle(item.startedAt)} /> : item.title || "Sem título"}</span>
                      {item.sealed && item.seconds > 0 ? <span className="sealed-duration">{durationLabel(item.seconds)}</span> : null}
                      {item.thermometer && !item.sealed ? <ThermometerDot level={item.thermometer} /> : null}
                    </span>
                    {others.length > 0 ? (
                      <span className="pn" data-el="nomes-de-quem-participou">
                        {participantNames(others.map((person) => person.name))}
                      </span>
                    ) : null}
                    {item.state === "recording" ? null : (
                      <span className="m-meta">
                        <span className="h">{clockTime(item.startedAt)}</span>
                        <span aria-hidden="true">·</span>
                        {others.length > 0 ? (
                          <span className="nm">{participantNames(others.map((person) => person.name.split(" ")[0] ?? person.name))}</span>
                        ) : (
                          <>
                            <AccessIcon />
                            <span className="nm">{access.label}</span>
                          </>
                        )}
                      </span>
                    )}
                    {status ? <span className={item.state === "recording" ? "m-status rec" : "m-status"}>{status}</span> : null}
                  </span>
                  <span className="vis" title={access.label} data-el="quem-ve">
                    <AccessIcon />
                    <span className="sr-only">{access.label}</span>
                  </span>
                  <span className="h">{clockTime(item.startedAt)}</span>
                </Link>
                {actions ? <MeetingRowMenu meetingId={item.id} title={item.sealed ? sealedTitle(item.startedAt) : item.title} isOwner={item.ownerId === viewer.id} canShare={viewerSharesItem(item, viewer.id)} access={access} /> : null}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
