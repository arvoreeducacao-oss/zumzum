import { Avatar } from "./Avatar";
import { CameraIcon, MicIcon } from "./icons";
import type { ClientSpeaker, ClientSpeakerOrigin } from "./meeting-types";
import { useOrganization } from "./OrganizationProvider";

const ORIGIN_LABEL: Record<ClientSpeakerOrigin, string> = {
  manual: "Confirmado",
  recorder: "Quem gravou",
  meet: "Pelo Meet",
  calendar: "Pela agenda",
  ai: "Pela conversa",
};

function statusOf(speaker: ClientSpeaker): { label: string; tone: string } {
  if (speaker.confirmed) return { label: ORIGIN_LABEL.manual, tone: "chip g" };
  if (speaker.anonymous) return { label: "Sem nome", tone: "chip w" };
  if (speaker.origin) return { label: ORIGIN_LABEL[speaker.origin], tone: "chip" };
  return { label: "Sem confirmar", tone: "chip" };
}

function detailOf(speaker: ClientSpeaker, canEdit: boolean, organizationName: string): string {
  if (speaker.email) return speaker.email;
  if (speaker.userId) return `Pessoa da ${organizationName}`;
  if (speaker.anonymous) return "O ZumZum não descobriu quem é.";
  return canEdit ? "Sem e-mail" : "";
}

function voiceDetailOf(speaker: ClientSpeaker, ownsMeeting: boolean): string | null {
  if (!speaker.anonymous || speaker.email || speaker.userId || !speaker.voice) return null;
  const origin = speaker.voice.source === "call" ? "Da chamada" : ownsMeeting ? "Do seu microfone" : "Do microfone de quem gravou";
  return speaker.voice.sample ? `${origin} · “${speaker.voice.sample}”` : origin;
}

type Props = { speakers: ClientSpeaker[]; canEdit: boolean; ownsMeeting: boolean; onPick: (speaker: string) => void };

export function SpeakerIdentities({ speakers, canEdit, ownsMeeting, onPick }: Props) {
  const organization = useOrganization();
  if (speakers.length === 0) return null;
  return (
    <div className="voices" data-el="vozes">
      {canEdit ? <p className="voices-intro">Confira quem é cada voz. Escolha a pessoa da {organization.name}, escreva o nome de quem é de fora ou junte duas vozes da mesma pessoa.</p> : null}
      <div>
        {speakers.map((speaker) => {
          const status = statusOf(speaker);
          const detail = detailOf(speaker, canEdit, organization.name);
          const voiceDetail = voiceDetailOf(speaker, ownsMeeting);
          return (
            <div key={speaker.speaker} className="step" data-el="voz">
              <Avatar initials={speaker.anonymous ? "?" : speaker.speaker.charAt(0).toUpperCase()} avatarUrl={speaker.avatarUrl} className="k" />
              <div style={{ minWidth: 0 }}>
                <div className="row wrap" style={{ gap: 6 }}>
                  <b>{speaker.speaker}</b>
                  <span className={status.tone}>{status.label}</span>
                </div>
                {voiceDetail ? (
                  <div className="muted small voice-detail" data-el="origem-e-trecho">
                    {speaker.voice?.source === "call" ? <CameraIcon /> : <MicIcon size={14} />}
                    <span>{voiceDetail}</span>
                  </div>
                ) : detail ? (
                  <div className="muted small" style={{ overflowWrap: "anywhere" }}>
                    {detail}
                  </div>
                ) : null}
              </div>
              {canEdit ? (
                <button type="button" className="btn sm" data-el="dizer-quem-e" onClick={() => onPick(speaker.speaker)}>
                  {speaker.anonymous ? "Dizer quem é" : "Corrigir"}
                </button>
              ) : (
                <span />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
