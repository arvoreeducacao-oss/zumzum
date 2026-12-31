import { describe, expect, it } from "vitest";
import { decideMeetingAccess, type MeetingAccessSubject, type MeetingVisibility } from "@/lib/authz";

const DOMAINS = ["exemplo.com", "parceira.com.br"];
const OWNER = { id: "owner-id", email: "lia.moreira@exemplo.com" };
const COLLEAGUE = { id: "colleague-id", email: "caio.tavares@exemplo.com" };
const SUPER_COLLEAGUE = { id: "super-id", email: "bruna.reis@parceira.com.br" };
const OUTSIDER = { id: "outsider-id", email: "alguem@gmail.com" };

function meeting(overrides: Partial<MeetingAccessSubject> = {}): MeetingAccessSubject {
  return {
    ownerId: OWNER.id,
    visibility: "private",
    folderId: null,
    shareTranscript: true,
    deletedAt: null,
    ...overrides,
  };
}

describe("decideMeetingAccess", () => {
  it("nega tudo quando não há usuário", () => {
    for (const visibility of ["private", "folder", "link"] as MeetingVisibility[]) {
      const access = decideMeetingAccess({
        meeting: meeting({ visibility, folderId: visibility === "folder" ? "folder-1" : null }),
        viewer: null,
        viewerSeesMeetingFolder: true,
        allowedDomains: DOMAINS,
      });
      expect(access).toMatchObject({ role: "none", canRead: false, canReadTranscript: false, canEdit: false });
    }
  });

  it("dá tudo ao dono em qualquer visibilidade", () => {
    for (const visibility of ["private", "folder", "link"] as MeetingVisibility[]) {
      for (const shareTranscript of [true, false]) {
        const access = decideMeetingAccess({
          meeting: meeting({ visibility, folderId: visibility === "folder" ? "folder-1" : null, shareTranscript }),
          viewer: OWNER,
          viewerSeesMeetingFolder: false,
          allowedDomains: DOMAINS,
        });
        expect(access).toEqual({
          role: "owner",
          canRead: true,
          canReadTranscript: true,
          canReadOwnerNotes: true,
          canEdit: true,
          canShare: true,
          inTrash: false,
        });
      }
    }
  });

  it("reunião privada não abre para colega, nem que ele seja da pasta", () => {
    const access = decideMeetingAccess({
      meeting: meeting({ visibility: "private", folderId: "folder-1" }),
      viewer: COLLEAGUE,
      viewerSeesMeetingFolder: true,
      allowedDomains: DOMAINS,
    });
    expect(access.canRead).toBe(false);
    expect(access.canReadTranscript).toBe(false);
  });

  it("pasta abre para membro e fecha para quem não é", () => {
    const subject = meeting({ visibility: "folder", folderId: "folder-1" });
    const member = decideMeetingAccess({
      meeting: subject,
      viewer: COLLEAGUE,
      viewerSeesMeetingFolder: true,
      allowedDomains: DOMAINS,
    });
    expect(member).toMatchObject({ role: "folder", canRead: true, canReadTranscript: true, canEdit: false, canReadOwnerNotes: false });
    const stranger = decideMeetingAccess({
      meeting: subject,
      viewer: COLLEAGUE,
      viewerSeesMeetingFolder: false,
      allowedDomains: DOMAINS,
    });
    expect(stranger.canRead).toBe(false);
  });

  it("visibilidade pasta sem pasta definida não abre para ninguém além do dono", () => {
    const access = decideMeetingAccess({
      meeting: meeting({ visibility: "folder", folderId: null }),
      viewer: COLLEAGUE,
      viewerSeesMeetingFolder: true,
      allowedDomains: DOMAINS,
    });
    expect(access.canRead).toBe(false);
  });

  it("link abre para qualquer pessoa logada de domínio permitido", () => {
    for (const viewer of [COLLEAGUE, SUPER_COLLEAGUE]) {
      const access = decideMeetingAccess({
        meeting: meeting({ visibility: "link" }),
        viewer,
        viewerSeesMeetingFolder: false,
        allowedDomains: DOMAINS,
      });
      expect(access).toMatchObject({ role: "link", canRead: true, canReadTranscript: true, canEdit: false });
    }
  });

  it("link não abre para e-mail de fora do domínio", () => {
    const access = decideMeetingAccess({
      meeting: meeting({ visibility: "link" }),
      viewer: OUTSIDER,
      viewerSeesMeetingFolder: true,
      allowedDomains: DOMAINS,
    });
    expect(access.canRead).toBe(false);
  });

  it("domínio parecido não passa", () => {
    for (const email of ["x@exemplo.com.evil.com", "x@evilexemplo.com", "x@sub.exemplo.com", "x@exemplo.co", "exemplo.com", ""]) {
      const access = decideMeetingAccess({
        meeting: meeting({ visibility: "link" }),
        viewer: { id: "v", email },
        viewerSeesMeetingFolder: true,
        allowedDomains: DOMAINS,
      });
      expect(access.canRead, email).toBe(false);
    }
  });

  it("dono com e-mail fora do domínio permitido perde o acesso", () => {
    const access = decideMeetingAccess({
      meeting: meeting({ ownerId: OUTSIDER.id }),
      viewer: OUTSIDER,
      viewerSeesMeetingFolder: false,
      allowedDomains: DOMAINS,
    });
    expect(access.canRead).toBe(false);
  });

  it("só notas: esconde a transcrição de membro da pasta e de quem tem o link", () => {
    const folderAccess = decideMeetingAccess({
      meeting: meeting({ visibility: "folder", folderId: "folder-1", shareTranscript: false }),
      viewer: COLLEAGUE,
      viewerSeesMeetingFolder: true,
      allowedDomains: DOMAINS,
    });
    expect(folderAccess).toMatchObject({ canRead: true, canReadTranscript: false });
    const linkAccess = decideMeetingAccess({
      meeting: meeting({ visibility: "link", shareTranscript: false }),
      viewer: COLLEAGUE,
      viewerSeesMeetingFolder: false,
      allowedDomains: DOMAINS,
    });
    expect(linkAccess).toMatchObject({ canRead: true, canReadTranscript: false });
  });

  it("as anotações cruas da pessoa nunca saem para outra pessoa", () => {
    for (const visibility of ["folder", "link"] as MeetingVisibility[]) {
      const access = decideMeetingAccess({
        meeting: meeting({ visibility, folderId: "folder-1" }),
        viewer: COLLEAGUE,
        viewerSeesMeetingFolder: true,
        allowedDomains: DOMAINS,
      });
      expect(access.canReadOwnerNotes).toBe(false);
    }
  });

  it("na lixeira só o dono enxerga, e sem poder editar", () => {
    const trashed = meeting({ visibility: "link", deletedAt: new Date() });
    const owner = decideMeetingAccess({ meeting: trashed, viewer: OWNER, viewerSeesMeetingFolder: false, allowedDomains: DOMAINS });
    expect(owner).toMatchObject({ role: "owner", canRead: true, canEdit: false, inTrash: true });
    const colleague = decideMeetingAccess({ meeting: trashed, viewer: COLLEAGUE, viewerSeesMeetingFolder: true, allowedDomains: DOMAINS });
    expect(colleague.canRead).toBe(false);
    const trashedFolder = meeting({ visibility: "folder", folderId: "folder-1", deletedAt: "2026-10-01T00:00:00Z" });
    const member = decideMeetingAccess({ meeting: trashedFolder, viewer: COLLEAGUE, viewerSeesMeetingFolder: true, allowedDomains: DOMAINS });
    expect(member.canRead).toBe(false);
  });

  it("ninguém além do dono edita, em nenhuma combinação", () => {
    for (const visibility of ["private", "folder", "link"] as MeetingVisibility[]) {
      for (const isMember of [true, false]) {
        for (const shareTranscript of [true, false]) {
          const access = decideMeetingAccess({
            meeting: meeting({ visibility, folderId: "folder-1", shareTranscript }),
            viewer: COLLEAGUE,
            viewerSeesMeetingFolder: isMember,
            allowedDomains: DOMAINS,
          });
          expect(access.canEdit).toBe(false);
          if (!access.canRead) expect(access.canReadTranscript).toBe(false);
        }
      }
    }
  });

  it("lista de domínios vazia fecha tudo", () => {
    const access = decideMeetingAccess({ meeting: meeting(), viewer: OWNER, viewerSeesMeetingFolder: false, allowedDomains: [] });
    expect(access.canRead).toBe(false);
  });
});

describe("decideMeetingAccess for specific people", () => {
  const shared = (overrides: Partial<MeetingAccessSubject> = {}) => meeting({ visibility: "people", ...overrides });

  it("lets a chosen person read the note and the transcript, without editing", () => {
    const access = decideMeetingAccess({ meeting: shared(), viewer: COLLEAGUE, viewerSeesMeetingFolder: false, viewerIsSharedPerson: true, allowedDomains: DOMAINS });
    expect(access).toEqual({ role: "people", canRead: true, canReadTranscript: true, canReadOwnerNotes: false, canEdit: false, canShare: false, inTrash: false });
  });

  it("lets a chosen person who took part in the call share and edit it, without the owner notes", () => {
    const access = decideMeetingAccess({ meeting: shared(), viewer: COLLEAGUE, viewerSeesMeetingFolder: false, viewerIsSharedPerson: true, viewerInCall: true, allowedDomains: DOMAINS });
    expect(access).toEqual({ role: "people", canRead: true, canReadTranscript: true, canReadOwnerNotes: false, canEdit: true, canShare: true, inTrash: false });
    const linked = decideMeetingAccess({ meeting: shared({ visibility: "link" }), viewer: COLLEAGUE, viewerSeesMeetingFolder: false, viewerInCall: true, allowedDomains: DOMAINS });
    expect(linked).toMatchObject({ role: "link", canShare: false, canEdit: false });
    const trashed = decideMeetingAccess({ meeting: shared({ deletedAt: new Date() }), viewer: COLLEAGUE, viewerSeesMeetingFolder: false, viewerIsSharedPerson: true, viewerInCall: true, allowedDomains: DOMAINS });
    expect(trashed).toMatchObject({ role: "none", canShare: false });
  });

  it("keeps out whoever was not chosen, even a team member", () => {
    const access = decideMeetingAccess({ meeting: shared({ folderId: "folder-1" }), viewer: COLLEAGUE, viewerSeesMeetingFolder: true, viewerIsSharedPerson: false, allowedDomains: DOMAINS });
    expect(access.role).toBe("none");
  });

  it("keeps out a chosen person when the note is in the trash or the domain is not allowed", () => {
    const trashed = decideMeetingAccess({ meeting: shared({ deletedAt: new Date() }), viewer: COLLEAGUE, viewerSeesMeetingFolder: false, viewerIsSharedPerson: true, allowedDomains: DOMAINS });
    const outsider = decideMeetingAccess({ meeting: shared(), viewer: OUTSIDER, viewerSeesMeetingFolder: false, viewerIsSharedPerson: true, allowedDomains: DOMAINS });
    expect(trashed.role).toBe("none");
    expect(outsider.role).toBe("none");
  });

  it("follows the old notes-only flag for the transcript", () => {
    const access = decideMeetingAccess({ meeting: shared({ shareTranscript: false }), viewer: COLLEAGUE, viewerSeesMeetingFolder: false, viewerIsSharedPerson: true, allowedDomains: DOMAINS });
    expect(access.canReadTranscript).toBe(false);
  });

  it("gives the owner full access", () => {
    const access = decideMeetingAccess({ meeting: shared(), viewer: OWNER, viewerSeesMeetingFolder: false, viewerIsSharedPerson: false, allowedDomains: DOMAINS });
    expect(access).toMatchObject({ role: "owner", canEdit: true });
  });
});
