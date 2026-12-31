import { isAllowedEmail } from "./identity";

export type MeetingVisibility = "private" | "folder" | "link" | "people";

export type MeetingAccessSubject = {
  ownerId: string;
  visibility: MeetingVisibility;
  folderId: string | null;
  shareTranscript: boolean;
  deletedAt: Date | string | null;
};

export type MeetingViewer = { id: string; email: string };

export type MeetingAccessRole = "owner" | "folder" | "people" | "link" | "none";

export type MeetingAccess = {
  role: MeetingAccessRole;
  canRead: boolean;
  canReadTranscript: boolean;
  canReadOwnerNotes: boolean;
  canEdit: boolean;
  canShare: boolean;
  inTrash: boolean;
};

export type MeetingAccessInput = {
  meeting: MeetingAccessSubject;
  viewer: MeetingViewer | null;
  viewerSeesMeetingFolder: boolean;
  viewerIsSharedPerson?: boolean;
  viewerInCall?: boolean;
  allowedDomains: string[];
};

const NO_ACCESS: MeetingAccess = {
  role: "none",
  canRead: false,
  canReadTranscript: false,
  canReadOwnerNotes: false,
  canEdit: false,
  canShare: false,
  inTrash: false,
};

export function decideMeetingAccess(input: MeetingAccessInput): MeetingAccess {
  const { meeting, viewer } = input;
  if (!viewer || !viewer.id) return NO_ACCESS;
  if (!isAllowedEmail(viewer.email, input.allowedDomains)) return NO_ACCESS;
  const inTrash = meeting.deletedAt !== null && meeting.deletedAt !== undefined;
  if (meeting.ownerId === viewer.id) {
    return {
      role: "owner",
      canRead: true,
      canReadTranscript: true,
      canReadOwnerNotes: true,
      canEdit: !inTrash,
      canShare: !inTrash,
      inTrash,
    };
  }
  if (inTrash) return NO_ACCESS;
  if (
    meeting.visibility === "folder" &&
    meeting.folderId !== null &&
    input.viewerSeesMeetingFolder
  ) {
    return {
      role: "folder",
      canRead: true,
      canReadTranscript: meeting.shareTranscript === true,
      canReadOwnerNotes: false,
      canEdit: false,
      canShare: false,
      inTrash: false,
    };
  }
  if (meeting.visibility === "people" && input.viewerIsSharedPerson === true) {
    return {
      role: "people",
      canRead: true,
      canReadTranscript: meeting.shareTranscript === true,
      canReadOwnerNotes: false,
      canEdit: input.viewerInCall === true,
      canShare: input.viewerInCall === true,
      inTrash: false,
    };
  }
  if (meeting.visibility === "link") {
    return {
      role: "link",
      canRead: true,
      canReadTranscript: meeting.shareTranscript === true,
      canReadOwnerNotes: false,
      canEdit: false,
      canShare: false,
      inTrash: false,
    };
  }
  return NO_ACCESS;
}

export const LISTABLE_MEETING_SQL = `(
  m.deleted_at IS NULL AND (
    m.owner_id = $viewer
    OR (
      m.visibility = 'folder'
      AND m.folder_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM folders f
        WHERE f.id = m.folder_id
          AND f.deleted_at IS NULL
          AND (
            f.is_public
            OR EXISTS (
              SELECT 1 FROM folder_members fm
              WHERE fm.folder_id = f.id AND fm.user_id = $viewer AND fm.removed_at IS NULL
            )
          )
      )
    )
    OR (
      m.visibility = 'people'
      AND EXISTS (
        SELECT 1 FROM meeting_shares ms
        JOIN users su ON lower(su.email) = ms.email
        WHERE ms.meeting_id = m.id AND su.id = $viewer
      )
    )
  )
)`;

export const ADMIN_LISTABLE_MEETING_SQL = `(
  m.deleted_at IS NULL AND (
    m.owner_id = $viewer
    OR (
      m.visibility = 'folder'
      AND m.folder_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM folders f WHERE f.id = m.folder_id AND f.deleted_at IS NULL)
    )
    OR (
      m.visibility = 'people'
      AND EXISTS (
        SELECT 1 FROM meeting_shares ms
        JOIN users su ON lower(su.email) = ms.email
        WHERE ms.meeting_id = m.id AND su.id = $viewer
      )
    )
  )
)`;

export function listableMeetingSql(viewerPlaceholder: string, viewerIsAdmin = false): string {
  return (viewerIsAdmin ? ADMIN_LISTABLE_MEETING_SQL : LISTABLE_MEETING_SQL).replaceAll("$viewer", viewerPlaceholder);
}

export function readableMeetingSql(viewerPlaceholder: string, viewerIsAdmin = false): string {
  return `(${listableMeetingSql(viewerPlaceholder, viewerIsAdmin)} OR (m.deleted_at IS NULL AND m.visibility = 'link'))`;
}

export const READABLE_TRANSCRIPT_SQL = "(m.owner_id = $viewer OR m.share_transcript)";

export function readableTranscriptSql(viewerPlaceholder: string): string {
  return READABLE_TRANSCRIPT_SQL.replaceAll("$viewer", viewerPlaceholder);
}
