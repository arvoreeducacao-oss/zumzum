import { drawings, type Drawing } from "./icon-drawings";

type IconProps = { size?: number };

const LOGO_BARS = "M11 43V57M28.5 28V72M46 13V87M63.5 32V68";
const LOGO_CORNER = 30;

export function Logo({ size = 24 }: IconProps) {
  const edge = 100 / size;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <rect width="100" height="100" rx={LOGO_CORNER} fill="#1F1D18" />
      <rect x={edge / 2} y={edge / 2} width={100 - edge} height={100 - edge} rx={LOGO_CORNER - edge / 2} fill="none" stroke="var(--seal-edge)" strokeWidth={edge} />
      <g transform="translate(13.35 13.35) scale(.733)">
        <path d={LOGO_BARS} fill="none" stroke="#FEFEFC" strokeWidth="9" strokeLinecap="round" />
        <circle cx="83" cy="50" r="10" fill="#FFC21A" />
      </g>
    </svg>
  );
}

const DRAWN_VIEW = "1.3333 1.3333 21.3333 21.3333";

const PIXELS = 0.75;

function Drawn({ drawing, size = 16 }: { drawing: Drawing; size?: number }) {
  return (
    <svg width={size} height={size} viewBox={DRAWN_VIEW} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {drawing.map(({ d, line, solid }) => (
        <path key={d} d={d} fill={solid ? "currentColor" : undefined} stroke={line ? undefined : "none"} strokeWidth={line ? line * PIXELS : undefined} />
      ))}
    </svg>
  );
}

export function HomeIcon() {
  return <Drawn drawing={drawings.Home} />;
}

export function NotesIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.FileText} size={size} />;
}

export function PeopleIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.People} size={size} />;
}

export function TasksIcon() {
  return <Drawn drawing={drawings.Tasks} />;
}

export function SearchIcon({ size = 14 }: IconProps) {
  return <Drawn drawing={drawings.Search} size={size} />;
}

export function CameraIcon() {
  return <Drawn drawing={drawings.VideoCamera} />;
}

export function MicIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.Microphone} size={size} />;
}

export function AgentIcon() {
  return <Drawn drawing={drawings.Agent} />;
}

export function SparkIcon() {
  return <Drawn drawing={drawings.Sparkle} />;
}

export function SendIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="var(--on-color)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
    </svg>
  );
}

export function CopyIcon() {
  return <Drawn drawing={drawings.Copy} size={14} />;
}

export function WarningIcon() {
  return <Drawn drawing={drawings.Warning} />;
}

export function CheckIcon({ color = "var(--on-color)" }: { color?: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" aria-hidden="true">
      <path d="m3.5 8.5 3 3 6-7" />
    </svg>
  );
}

export function LinkIcon() {
  return <Drawn drawing={drawings.Link} size={14} />;
}

export function ChartIcon() {
  return <Drawn drawing={drawings.ChartBar} size={14} />;
}

export function KeyIcon() {
  return <Drawn drawing={drawings.Key} size={14} />;
}

export function RecordDot() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <circle cx="6" cy="6" r="5" fill="var(--on-color)" />
    </svg>
  );
}

export function StopSquare() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <rect width="10" height="10" rx="2" fill="var(--on-color)" />
    </svg>
  );
}

export function ChevronDownIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m4 6 4 4 4-4" />
    </svg>
  );
}

export function CloseIcon({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m4 4 8 8M12 4l-8 8" />
    </svg>
  );
}

export function MenuIcon() {
  return <Drawn drawing={drawings.Menu} />;
}

export function Wave({ heights }: { heights: number[] }) {
  return (
    <span className="wave" aria-hidden="true">
      {heights.map((height, index) => (
        <b key={index} style={{ height }} />
      ))}
    </span>
  );
}

export function CalendarIcon() {
  return <Drawn drawing={drawings.CalendarBlank} />;
}

export function TrashIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.Trash} size={size} />;
}

export function LinesIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M3 4.5h10M3 8h10M3 11.5h6" />
    </svg>
  );
}

export function FolderIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.Folder} size={size} />;
}

export function PlusIcon({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

export function DownloadIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.DownloadSimple} size={size} />;
}

export function InboxIcon() {
  return <Drawn drawing={drawings.Tray} />;
}

export function SettingsIcon() {
  return <Drawn drawing={drawings.Settings} />;
}

export function HelpIcon() {
  return <Drawn drawing={drawings.Question} />;
}

export function QuoteIcon() {
  return <Drawn drawing={drawings.ChatCircleText} />;
}

export function PuzzleIcon() {
  return <Drawn drawing={drawings.PuzzlePiece} />;
}

export function LaptopIcon() {
  return <Drawn drawing={drawings.Laptop} />;
}

export function SignOutIcon() {
  return <Drawn drawing={drawings.SignOut} />;
}

export function LockIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.LockSimple} size={size} />;
}

export function GlobeIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.Globe} size={size} />;
}

export function MoreIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" />
    </svg>
  );
}

export function GripIcon({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" />
    </svg>
  );
}

export function ShareIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.Export} size={size} />;
}

export function ChevronRightIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 4 4 4-4 4" />
    </svg>
  );
}

export function ChevronLeftIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m10 4-4 4 4 4" />
    </svg>
  );
}

export function BackIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13 8H3M7.5 3.5 3 8l4.5 4.5" />
    </svg>
  );
}

export function PauseIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.Pause} size={size} />;
}

export function PlayIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.Play} size={size} />;
}

export function SoundIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.Waveform} size={size} />;
}

export function ClockIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.Clock} size={size} />;
}

export function ExternalIcon({ size = 16 }: IconProps) {
  return <Drawn drawing={drawings.ArrowSquareOut} size={size} />;
}
