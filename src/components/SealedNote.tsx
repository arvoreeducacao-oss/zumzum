"use client";

import Link from "next/link";
import { type ReactNode, useCallback, useState } from "react";
import type { NoteParticipant } from "@/lib/meeting-participants";
import {
  APP_DOWNLOAD_HREF,
  askAccessHref,
  LINK_DETAIL,
  LINK_HEADING,
  OLD_LINK_DETAIL,
  OLD_LINK_HEADING,
  openInAppHref,
  SEALED_DETAIL,
  SEALED_HEADING,
  SEALED_WAITING,
} from "@/lib/sealed-view";
import { LinkBrowserNotice } from "./BrowserGate";
import { useBrowserKeys } from "./BrowserKeys";
import { BrowserSealedNote, OpeningHere } from "./BrowserSealedNote";
import { EmptyState } from "./EmptyState";
import { BackIcon, LockIcon } from "./icons";
import { MeetingParticipants } from "./MeetingParticipants";
import type { ClientMeeting } from "./meeting-types";
import { noteCrumbRoot } from "./NoteView";
import { useLinkState } from "./use-link-state";

type Props = {
  meeting: Pick<ClientMeeting, "id" | "visibility" | "folderId" | "folderName" | "state" | "startedAt" | "resumedAt" | "ownerName" | "summaryProgress">;
  title: string;
  isOwner: boolean;
  whenLabel: string;
  durationLabel: string;
  participants: NoteParticipant[];
  byLink?: { ownerEmail: string } | null;
  inTeam?: boolean;
};

function SealedActions({ href }: { href: string }) {
  return (
    <div className="sealed-actions">
      <a className="btn primary sealed-open" href={href} data-el="abrir-no-app">
        Abrir no ZumZum
      </a>
      <Link className="btn" href={APP_DOWNLOAD_HREF} data-el="baixar-o-app">
        Baixar o app
      </Link>
    </div>
  );
}

export function SealedNote({ meeting, title: sealedTitle, isOwner, whenLabel, durationLabel, participants, byLink = null, inTeam = false }: Props) {
  const crumbRoot = noteCrumbRoot(meeting, isOwner, inTeam);
  const { state, place } = useBrowserKeys();
  const browser = state.kind;
  const [opened, setOpened] = useState<{ title: string | null } | null>(null);
  const markOpened = useCallback((openedTitle: string | null) => setOpened({ title: openedTitle }), []);
  const title = opened?.title ?? sealedTitle;
  const opensHere = browser === "linked" && !byLink;
  const waiting = isOwner && meeting.state === "summarizing";
  const link = useLinkState();
  let heading = SEALED_HEADING;
  let detail = waiting ? `${SEALED_WAITING} ${SEALED_DETAIL}` : SEALED_DETAIL;
  let action: ReactNode = <SealedActions href={openInAppHref(meeting.id)} />;
  if (byLink) {
    if (link.kind === "key") {
      heading = LINK_HEADING;
      detail = LINK_DETAIL;
      action = <SealedActions href={openInAppHref(meeting.id, link.fragment)} />;
    } else if (link.kind === "old") {
      heading = OLD_LINK_HEADING;
      detail = OLD_LINK_DETAIL;
      action = byLink.ownerEmail ? (
        <div className="sealed-actions">
          <a className="btn primary" href={askAccessHref(byLink.ownerEmail, title, link.pageUrl)} data-el="pedir-acesso">
            Pedir acesso
          </a>
        </div>
      ) : null;
    } else {
      action = null;
    }
  }
  return (
    <main className="main">
      <div className="top note-top">
        <Link href={crumbRoot.href} className="m-ib only-mobile" data-el="voltar" aria-label={`Voltar para ${crumbRoot.label}`}>
          <BackIcon />
        </Link>
        <span className="crumb" data-el="caminho">
          <Link href={crumbRoot.href}>{crumbRoot.label}</Link> / <b>{title}</b>
        </span>
        <span className="sp" />
      </div>
      <div className="body">
        <div className="col note" data-el="reuniao-cifrada">
          <h1 data-el="titulo">{title}</h1>
          <div className="note-meta" data-el="meta">
            <span className="note-when" data-el="quando">
              {durationLabel ? `${whenLabel} · ${durationLabel}` : whenLabel}
            </span>
            <MeetingParticipants people={participants} />
            {opensHere && opened ? (
              <span className="status-dot ok" data-el="aberta-neste-navegador">
                Aberta neste {place}
              </span>
            ) : null}
          </div>
          {browser === "unlinked" && !byLink ? <LinkBrowserNotice /> : null}
          {opensHere ? (
            <BrowserSealedNote
              meetingId={meeting.id}
              startedAt={meeting.startedAt}
              resumedAt={meeting.resumedAt}
              ownerName={meeting.ownerName}
              teamId={meeting.visibility === "folder" ? meeting.folderId : null}
              ended={meeting.state !== "recording"}
              writing={waiting}
              progress={meeting.summaryProgress}
              onOpened={markOpened}
            />
          ) : browser === "checking" && !byLink ? (
            <OpeningHere />
          ) : (
            <EmptyState
              icon={<LockIcon size={20} />}
              title={heading}
              el="abre-so-no-app"
              action={action}
            >
              {detail}
            </EmptyState>
          )}
        </div>
      </div>
    </main>
  );
}
