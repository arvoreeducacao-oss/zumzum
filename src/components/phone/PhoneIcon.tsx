import { PHONE_ICON_PATHS, type PhoneIconName } from "./icon-paths";

export function PhoneIcon({ name, size = 22 }: { name: PhoneIconName; size?: number }) {
  return (
    <svg className="ph-ic" width={size} height={size} viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
      <path d={PHONE_ICON_PATHS[name]} />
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
