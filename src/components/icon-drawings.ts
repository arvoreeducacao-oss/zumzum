export type Shape = { d: string; line?: number; solid?: boolean };

export type Drawing = readonly [Shape, ...Shape[]];

const line = (d: string, width = 2): Shape => ({ d, line: width });
const solid = (d: string): Shape => ({ d, solid: true });
const ringPath = (x: number, y: number, r: number) =>
  `M${x} ${y - r}a${r} ${r} 0 1 0 0 ${2 * r}a${r} ${r} 0 0 0 0-${2 * r}z`;
const ring = (x: number, y: number, r: number) => line(ringPath(x, y, r));
const dot = (x: number, y: number, r = 1.15) => solid(ringPath(x, y, r));
const box = (x: number, y: number, width: number, height: number, r: number) => {
  const across = width - 2 * r;
  const down = height - 2 * r;
  return line(
    `M${x + r} ${y}h${across}a${r} ${r} 0 0 1 ${r} ${r}v${down}a${r} ${r} 0 0 1-${r} ${r}h-${across}a${r} ${r} 0 0 1-${r}-${r}v-${down}a${r} ${r} 0 0 1 ${r}-${r}z`,
  );
};
const disc = ring(12, 12, 8.2);
const slash = line("M4.4 4.4l15.2 15.2");
const tray = line("M4 16.2A3.8 3.8 0 0 0 7.8 20h8.4a3.8 3.8 0 0 0 3.8-3.8");
const square = box(4, 4, 16, 16, 4.6);
const folder = line("M4 8.7a4 4 0 0 1 4-4h1.5c1 0 1.95.4 2.65 1.1l.55.55c.4.4.95.65 1.5.65H16a4 4 0 0 1 4 4v4.2a4.2 4.2 0 0 1-4.2 4.2H8.2A4.2 4.2 0 0 1 4 15.2z");
const sheet = line("M13.2 3.8H9.4A4.4 4.4 0 0 0 5 8.2v7.6a4.4 4.4 0 0 0 4.4 4.4h5.2a4.4 4.4 0 0 0 4.4-4.4V9.6z");
const fold = line("M13.2 4v2.8A2.8 2.8 0 0 0 16 9.6h2.8");
const check = line("M8.6 12.3l2.4 2.4 4.5-4.9");
const bubble = line("M12 3.8a8.2 8.2 0 1 1-3.9 15.4l-3.2.9a.8.8 0 0 1-1-1l.9-3.2A8.2 8.2 0 0 1 12 3.8z");
const person: [Shape, Shape] = [ring(10, 8.2, 3.9), line("M3.6 20c.5-3.5 3.1-5.8 6.4-5.8 1.3 0 2.5.35 3.5 1")];
const forwards = line("M19.4 12a7.4 7.4 0 1 1-2.2-5.2L19.4 9M19.6 4.6V9h-4.4");
const globe: Drawing = [
  disc,
  line("M4 12h16M12 3.8c2.3 2.3 3.4 5 3.4 8.2s-1.1 5.9-3.4 8.2c-2.3-2.3-3.4-5-3.4-8.2s1.1-5.9 3.4-8.2z"),
];

export const drawings = {
  Agent: [disc, line("M10 10.2v2.2M14.6 10.2v2.2")],
  Archive: [
    box(3.8, 4.4, 16.4, 5, 2.2),
    line("M5.4 9.4v6.2A4.4 4.4 0 0 0 9.8 20h4.4a4.4 4.4 0 0 0 4.4-4.4V9.4M10 13.4h4"),
  ],
  ArrowClockwise: [forwards],
  ArrowSquareOut: [
    line("M13.6 4.4h6v6M19.2 4.8L11.6 12.4"),
    line("M10 5.4H8.6a4.2 4.2 0 0 0-4.2 4.2v5.8a4.2 4.2 0 0 0 4.2 4.2h5.8a4.2 4.2 0 0 0 4.2-4.2V14"),
  ],
  Browsers: [
    box(3.8, 8.4, 13, 11.6, 3.8),
    line("M4 12.6h12.6M8 4.6c.5-.4 1.1-.6 1.8-.6h6.4A3.8 3.8 0 0 1 20 7.8v5.4c0 .7-.2 1.3-.6 1.8"),
  ],
  CalendarBlank: [box(4, 5.2, 16, 14.8, 4.2), line("M4.2 10.2h15.6M8.4 3.6v3M15.6 3.6v3")],
  ChartBar: [line("M5.6 13.4V19M12 5v14M18.4 9.6V19")],
  ChatCircleText: [bubble, line("M8.6 10.4h6.8M8.6 13.8h4")],
  Clock: [disc, line("M12 7.6v4.6l3 1.8")],
  Copy: [box(8.8, 8.8, 11.2, 11.2, 3.8), line("M5.5 15A3 3 0 0 1 4 12.4V7.8A3.8 3.8 0 0 1 7.8 4h4.6A3 3 0 0 1 15 5.5")],
  DeviceMobile: [box(6.8, 3.6, 10.4, 16.8, 3.8), line("M11 16.8h2")],
  DownloadSimple: [line("M12 4v10.6M7.8 10.6l4.2 4.2 4.2-4.2"), tray],
  EnvelopeSimple: [box(3.8, 5.2, 16.4, 13.6, 4.2), line("M4.8 8.4l5.1 3.8a3.6 3.6 0 0 0 4.2 0l5.1-3.8")],
  Export: [
    line("M12 14.2V4M8.4 7.4L12 3.8l3.6 3.6"),
    line("M7.8 10.4A3.8 3.8 0 0 0 4 14.2v2A3.8 3.8 0 0 0 7.8 20h8.4a3.8 3.8 0 0 0 3.8-3.8v-2a3.8 3.8 0 0 0-3.8-3.8"),
  ],
  FileText: [sheet, fold, line("M9 13.2h6M9 16.4h3.4")],
  Folder: [
    line("M4 8.7a4 4 0 0 1 4-4h1.5c1 0 1.95.4 2.65 1.1l.55.55c.4.4.95.65 1.5.65H16a4 4 0 0 1 4 4v4.2a4.2 4.2 0 0 1-4.2 4.2H8.2A4.2 4.2 0 0 1 4 15.2z"),
    line("M4.6 11.2h14.8"),
  ],
  FolderPlus: [folder, line("M12 10.4v5.2M9.4 13h5.2")],
  Globe: globe,
  Home: [
    line("M4 11.3c0-1.2.55-2.35 1.5-3.1l4.05-3.25a3.9 3.9 0 0 1 4.9 0L18.5 8.2A4 4 0 0 1 20 11.3V15.6a4.4 4.4 0 0 1-4.4 4.4H8.4A4.4 4.4 0 0 1 4 15.6z"),
    line("M9.4 15.4h5.2"),
  ],
  Key: [ring(8.3, 15.7, 4.1), line("M11.3 12.7l8.3-8.3M16 8l2.6 2.6")],
  Laptop: [box(5, 5, 14, 10.6, 3.2), line("M3.4 19.2h17.2")],
  Link: [line("M10 7.6H8.2a4.4 4.4 0 0 0 0 8.8H10M14 7.6h1.8a4.4 4.4 0 0 1 0 8.8H14M9 12h6")],
  LockSimple: [box(5, 10.2, 14, 9.8, 3.8), line("M8.2 10.2V7.8a3.8 3.8 0 0 1 7.6 0v2.4")],
  Menu: [line("M3.75 8.6h16.5M3.75 15.4h10.85", 2.25)],
  Microphone: [box(8.6, 3.6, 6.8, 11, 3.4), line("M5.2 11.6a6.8 6.8 0 0 0 13.6 0M12 18.4v2")],
  MicrophoneSlash: [
    line("M15.4 10.4V7a3.4 3.4 0 0 0-6.4-1.6M8.6 8.8v2.4a3.4 3.4 0 0 0 5 3M5.2 11.6a6.8 6.8 0 0 0 10.6 5.6M18.8 11.6c0 .9-.2 1.8-.5 2.6M12 18.4v2"),
    slash,
  ],
  Pause: [box(5.8, 5, 4.4, 14, 1.9), box(13.8, 5, 4.4, 14, 1.9)],
  PencilSimple: [
    line("M15.1 5.1a2.7 2.7 0 0 1 3.8 3.8l-9.2 9.2a4 4 0 0 1-1.9 1.05l-2.9.7a.6.6 0 0 1-.73-.73l.7-2.9a4 4 0 0 1 1.05-1.9zM13 7.2l3.8 3.8"),
  ],
  People: [
    ring(9.2, 8.2, 3.7),
    line("M3 19.2c.5-3.1 3-5.1 6.2-5.1s5.7 2 6.2 5.1M15.8 4.9a3.7 3.7 0 0 1 0 6.6M18.3 14.7c1.5.8 2.5 2.4 2.8 4.5"),
  ],
  Play: [line("M8 6.6a1.7 1.7 0 0 1 2.6-1.45l8 5.4a1.7 1.7 0 0 1 0 2.9l-8 5.4A1.7 1.7 0 0 1 8 17.4z")],
  PuzzlePiece: [
    line("M9.6 7a2.4 2.4 0 1 1 4.6 0h2.2A2.6 2.6 0 0 1 19 9.6v1.6a2.4 2.4 0 1 0 0 4.6v1.6a2.6 2.6 0 0 1-2.6 2.6H7.6A2.6 2.6 0 0 1 5 17.4V9.6A2.6 2.6 0 0 1 7.6 7z"),
  ],
  Question: [disc, line("M9.8 9.8a2.3 2.3 0 1 1 3.4 2c-.8.4-1.2.8-1.2 1.5"), dot(12, 16.2, 1.1)],
  Search: [ring(10.9, 10.9, 6.9), line("M16.2 16.2l4 4", 2.4)],
  Settings: [line("M4 8h4.2M14.6 8H20M4 16h5.4M15.8 16H20"), ring(11.4, 8, 2.6), ring(12.6, 16, 2.6)],
  SignOut: [
    line("M10.2 4.4H8.6a4.2 4.2 0 0 0-4.2 4.2v6.8a4.2 4.2 0 0 0 4.2 4.2h1.6M10.4 12h9.4M16 7.8l4.2 4.2-4.2 4.2"),
  ],
  SlidersHorizontal: [line("M8 4v3.6M8 12.8V20M16 4v7.2M16 16.4V20"), ring(8, 10.2, 2.6), ring(16, 13.8, 2.6)],
  Sparkle: [
    line("M12 3.8c.7 4.9 3.3 7.5 8.2 8.2-4.9.7-7.5 3.3-8.2 8.2-.7-4.9-3.3-7.5-8.2-8.2 4.9-.7 7.5-3.3 8.2-8.2z"),
  ],
  Star: [
    line("M10.9 4.7a1.25 1.25 0 0 1 2.2 0l1.75 3.55c.18.36.53.6.93.67l3.92.57a1.25 1.25 0 0 1 .7 2.13l-2.84 2.76c-.29.28-.42.69-.35 1.09l.67 3.9a1.25 1.25 0 0 1-1.82 1.32l-3.5-1.84a1.25 1.25 0 0 0-1.16 0l-3.5 1.84a1.25 1.25 0 0 1-1.82-1.32l.67-3.9c.07-.4-.06-.81-.35-1.09L3.56 11.62a1.25 1.25 0 0 1 .7-2.13l3.92-.57c.4-.07.75-.31.93-.67z"),
  ],
  Stop: [box(5.4, 5.4, 13.2, 13.2, 3.8)],
  Tasks: [disc, check],
  Trash: [
    line("M4.4 7h15.2M9 7V6a2.2 2.2 0 0 1 2.2-2.2h1.6A2.2 2.2 0 0 1 15 6v1"),
    line("M6 7l.62 9.1a4.4 4.4 0 0 0 4.39 4.1h1.98a4.4 4.4 0 0 0 4.39-4.1L18 7"),
  ],
  Tray: [
    square,
    line("M4.2 13h3.2c.8 0 1.5.5 1.8 1.2a1.9 1.9 0 0 0 1.8 1.2h2a1.9 1.9 0 0 0 1.8-1.2c.3-.7 1-1.2 1.8-1.2h3.2"),
  ],
  UserPlus: [...person, line("M18 13.6v6.4M14.8 16.8h6.4")],
  UsersThree: [
    ring(12, 8.6, 3.4),
    line("M6.6 19.4c.4-3 2.6-4.9 5.4-4.9s5 1.9 5.4 4.9M6.2 6a3 3 0 0 0-.8 5.3M17.8 6a3 3 0 0 1 .8 5.3M3.2 17c.1-1 .4-1.9 1-2.6M20.8 17c-.1-1-.4-1.9-1-2.6"),
  ],
  VideoCamera: [box(3.8, 6.4, 11.6, 11.2, 3.8), line("M15.4 10.8l3.4-2a.9.9 0 0 1 1.4.8v4.8a.9.9 0 0 1-1.4.8l-3.4-2")],
  Warning: [
    line("M10.2 5.2a2.1 2.1 0 0 1 3.6 0l5.9 10.5a2.1 2.1 0 0 1-1.8 3.1H6.1a2.1 2.1 0 0 1-1.8-3.1zM12 9.4v3.2"),
    dot(12, 15.6, 1.1),
  ],
  Waveform: [line("M4.2 10.4v3.2M8.1 7.2v9.6M12 4.2v15.6M15.9 8v8M19.8 10.6v2.8")],
  WifiSlash: [
    line("M8.4 15.2a5.4 5.4 0 0 1 4.8-1.3M5.4 11.6a10 10 0 0 1 3.6-2.2M13.4 8.7a10 10 0 0 1 5.2 2.9M3 8a14 14 0 0 1 2.4-1.8M10.2 4.9A14 14 0 0 1 21 8"),
    dot(12, 18.6, 1.3),
    slash,
  ],
} satisfies Record<string, Drawing>;

const full = (...shapes: Shape[]): Shape[] => shapes.map((shape) => ({ ...shape, solid: true }));

export const filledDrawings = {
  Microphone: [...full(drawings.Microphone[0]), drawings.Microphone[1]],
  Pause: full(...drawings.Pause),
  Play: full(drawings.Play[0]),
  Stop: full(drawings.Stop[0]),
  VideoCamera: full(...drawings.VideoCamera),
} satisfies Partial<Record<keyof typeof drawings, readonly Shape[]>>;
