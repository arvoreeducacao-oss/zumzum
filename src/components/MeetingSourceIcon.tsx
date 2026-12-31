import type { MeetingSource } from "@/lib/meetings";
import { CameraIcon, DownloadIcon, MicIcon } from "./icons";

export function MeetingSourceIcon({ source }: { source: MeetingSource }) {
  return <span className="ic">{source === "captions" ? <CameraIcon /> : source === "granola" ? <DownloadIcon /> : <MicIcon />}</span>;
}
