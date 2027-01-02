import type { Shape } from "../icon-drawings";
import { PHONE_DRAWINGS, PHONE_ICON_PATHS, type PhoneIconName } from "./icon-paths";

function DrawnPhoneIcon({ shapes, size }: { shapes: readonly Shape[]; size: number }) {
  return (
    <svg className="ph-ic" width={size} height={size} viewBox="1 1 22 22" fill="none" aria-hidden="true">
      {shapes.map(({ d, line, solid }) => (
        <path key={d} d={d} fill={solid ? "currentColor" : undefined} stroke={line ? "currentColor" : undefined} strokeWidth={line} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </svg>
  );
}

export function PhoneIcon({ name, size = 22 }: { name: PhoneIconName; size?: number }) {
  if (name in PHONE_DRAWINGS) return <DrawnPhoneIcon shapes={PHONE_DRAWINGS[name as keyof typeof PHONE_DRAWINGS]} size={size} />;
  return (
    <svg className="ph-ic" width={size} height={size} viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
      <path d={PHONE_ICON_PATHS[name as keyof typeof PHONE_ICON_PATHS]} />
    </svg>
  );
}

export function AgentLineIcon({ size = 22 }: { size?: number }) {
  return (
    <svg className="ph-ic" width={size} height={size} viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
      <circle cx="128" cy="128" r="96" fill="none" stroke="currentColor" strokeWidth="24" />
      <rect x="95" y="94" width="23" height="48" rx="11.5" />
      <rect x="147" y="94" width="23" height="48" rx="11.5" />
    </svg>
  );
}
