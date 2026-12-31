"use client";

import type { ClientSpeaker } from "../../meeting-types";
import { SpeakerIdentities } from "../../SpeakerIdentities";
import { PhoneSheet } from "../PhoneSheet";

type VoicesSheetProps = { speakers: ClientSpeaker[]; canName: boolean; ownsMeeting: boolean; onPick: (speaker: string) => void; onClose: () => void };

export function VoicesSheet({ speakers, canName, ownsMeeting, onPick, onClose }: VoicesSheetProps) {
  return (
    <PhoneSheet title="Quem falou" dataEl="folha-vozes" onClose={onClose}>
      <SpeakerIdentities speakers={speakers} canEdit={canName} ownsMeeting={ownsMeeting} onPick={onPick} />
    </PhoneSheet>
  );
}
