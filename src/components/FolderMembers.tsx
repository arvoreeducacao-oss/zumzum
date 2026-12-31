"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Avatar } from "@/components/Avatar";
import { api, errorMessage } from "@/lib/client-api";
import { GlobeIcon, LockIcon } from "./icons";
import { useOrganization } from "./OrganizationProvider";

type Member = { userId: string; name: string; email: string; avatarUrl: string | null; initials: string };

type Props = {
  folderId: string;
  members: Member[];
  viewerId: string;
  viewerIsMember: boolean;
  viewerIsAdmin: boolean;
  isPublic: boolean;
};

export function FolderMembers({ folderId, members, viewerId, viewerIsMember, viewerIsAdmin, isPublic }: Props) {
  const router = useRouter();
  const organization = useOrganization();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState("");

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await action();
      router.refresh();
      return true;
    } catch (caught) {
      setError(errorMessage(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function removeMember(userId: string) {
    void run(() => api(`/api/folders/${folderId}/members`, { method: "DELETE", body: { userId } }));
  }

  function addMember(event: React.FormEvent) {
    event.preventDefault();
    void run(() => api(`/api/folders/${folderId}/members`, { body: { email } })).then((added) => {
      if (added) setEmail("");
    });
  }

  function changeReaders(nextIsPublic: boolean) {
    void run(() => api(`/api/folders/${folderId}`, { method: "PATCH", body: { isPublic: nextIsPublic } }));
  }

  const errorNotice = error ? (
    <div className="notice r" role="alert" style={{ marginTop: 12 }}>
      <span>{error}</span>
    </div>
  ) : null;

  return (
    <section className="team-panel" aria-label="Quem está no time" data-el="pessoas-do-time">
      {viewerIsAdmin ? (
        <>
          <div className="team-readers" data-el="visibilidade-time">
            <label htmlFor="quem-le-o-time">Quem lê as reuniões</label>
            <span className="select-with-icon">
              {isPublic ? <GlobeIcon size={14} /> : <LockIcon size={14} />}
              <select
                id="quem-le-o-time"
                className="btn"
                data-el="quem-le"
                value={isPublic ? "company" : "team"}
                disabled={busy}
                onChange={(event) => changeReaders(event.target.value === "company")}
              >
                <option value="team">Só quem está no time</option>
                <option value="company">Toda a empresa</option>
              </select>
            </span>
          </div>
          <form className="team-add" data-el="adicionar-pessoa" onSubmit={addMember}>
            <label className="sr-only" htmlFor="email-de-quem-entra">
              E-mail de quem entra no time
            </label>
            <input
              id="email-de-quem-entra"
              className="field"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder={organization.emailExample}
              maxLength={254}
              autoComplete="off"
            />
            <button type="submit" className="btn" data-el="adicionar" disabled={busy || !email.trim()}>
              Adicionar
            </button>
          </form>
          {errorNotice}
        </>
      ) : null}
      {members.length === 0 ? (
        <p className="team-note" data-el="time-sem-pessoas">
          Ninguém no time ainda.
        </p>
      ) : (
        <div className="members">
          {members.map((member) => {
            const isViewer = member.userId === viewerId;
            return (
              <div key={member.userId} className="member-row" data-el={isViewer ? "voce-no-time" : undefined}>
                <Avatar initials={member.initials} avatarUrl={member.avatarUrl} className={isViewer ? "av g" : "av"} />
                <span className="member-who">
                  <b>{member.name}</b>
                  <span className="member-email">{member.email}</span>
                </span>
                {viewerIsAdmin ? (
                  <button
                    type="button"
                    className="btn ghost xs"
                    data-el="tirar-do-time"
                    aria-label={`Tirar ${member.name} do time`}
                    disabled={busy}
                    onClick={() => removeMember(member.userId)}
                  >
                    Tirar
                  </button>
                ) : isViewer ? (
                  <button type="button" className="btn xs" data-el="sair-do-time" disabled={busy} onClick={() => removeMember(member.userId)}>
                    Sair do time
                  </button>
                ) : (
                  <span />
                )}
              </div>
            );
          })}
        </div>
      )}
      {viewerIsAdmin ? null : (
        <>
          <p className="team-note" data-el="pedir-acesso">
            {viewerIsMember ? "Para chamar alguém para o time, fale com quem administra o ZumZum." : "Para entrar no time, fale com quem administra o ZumZum."}
          </p>
          {errorNotice}
        </>
      )}
    </section>
  );
}
