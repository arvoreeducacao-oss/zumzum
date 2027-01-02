import type { KeyboardPhone } from "@/lib/app-dictation";

const KEY = 25;
const ROWS = [
  { keys: 10, left: 6, top: 32 },
  { keys: 9, left: 20, top: 62 },
  { keys: 7, left: 49, top: 92 },
];
const WIDE_KEYS = [
  { left: 6, top: 92, width: 35 },
  { left: 259, top: 92, width: 35 },
  { left: 6, top: 122, width: 33 },
  { left: 43, top: 122, width: 33 },
  { left: 80, top: 122, width: 142 },
  { left: 226, top: 122, width: 68 },
];
const SWITCH_KEYS = [268.6, 272.9, 277.2, 281.5];
const BARS = [14, 30, 46, 26, 52, 34, 20, 40, 24, 12];

const GUIDES: Record<KeyboardPhone, { keyboards: string[]; steps: string[]; spoken: string }> = {
  ios: {
    keyboards: ["Português", "Emoji", "ZumZum"],
    steps: ["Segure o globo", "Escolha ZumZum", "Toque no símbolo e fale"],
    spoken: "Como ditar: segure o globo do teclado, escolha ZumZum, toque no símbolo no canto direito de cima e fale.",
  },
  android: {
    keyboards: ["Português", "Inglês", "Ditado do ZumZum"],
    steps: ["Toque no botão de teclados", "Escolha Ditado do ZumZum", "Fale e toque no certo"],
    spoken: "Como ditar: toque no botão de teclados, embaixo do teclado, escolha Ditado do ZumZum, fale e toque no certo. Depois, o seu teclado volta sozinho.",
  },
};

export function KeyboardGuide({ phone }: { phone: KeyboardPhone }) {
  const { keyboards, steps, spoken } = GUIDES[phone];
  return (
    <div className={`ph-keys ${phone}`} role="img" aria-label={spoken} data-el="como-abrir-o-teclado">
      <svg viewBox="0 0 300 180" aria-hidden="true">
        <g className="keys">
          {ROWS.flatMap(({ keys, left, top }) => Array.from({ length: keys }, (_, place) => <rect key={`${top}-${place}`} x={left + place * 29} y={top} width={KEY} height={KEY} rx="5" />))}
          {WIDE_KEYS.map(({ left, top, width }) => (
            <rect key={`${top}-${left}`} x={left} y={top} width={width} height={KEY} rx="5" />
          ))}
        </g>
        {phone === "ios" ? <Globe /> : <SwitchButton />}
        <g className="wave">
          {BARS.map((height, place) => (
            <rect key={place} x={103 + place * 10} y={85 - height / 2} width="5" height={height} rx="2.5" style={{ animationDelay: `${place * -130}ms` }} />
          ))}
        </g>
        {phone === "ios" ? <Mark /> : <Confirm />}
        <g className="menu">
          <rect x="8" y="44" width="168" height="98" rx="14" />
          <rect className="chosen" x="12" y="108" width="160" height="30" rx="10" />
          {keyboards.map((name, place) => (
            <text key={name} x="24" y={68 + place * 30}>
              {name}
            </text>
          ))}
        </g>
        <g className="touch">
          <circle r="13" />
        </g>
      </svg>
      <ol aria-hidden="true">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </div>
  );
}

function Globe() {
  return (
    <g className="switch">
      <circle cx="24" cy="162" r="8" />
      <path d="M16 162h16M24 154c5 4.6 5 11.4 0 16M24 154c-5 4.6-5 11.4 0 16" />
    </g>
  );
}

function SwitchButton() {
  return (
    <g className="switch">
      <rect x="265" y="156" width="20" height="13" rx="2.5" />
      <path d={`${SWITCH_KEYS.map((x) => `M${x} 160h.1M${x} 163h.1`).join("")}M271.5 166h7`} />
    </g>
  );
}

function Mark() {
  return (
    <g className="sign">
      <path d="M269.2 14.6v3M272.8 11.5v9.2M276.4 8.5v15.2M280 12.3v7.5" />
      <circle cx="284" cy="16.1" r="2" />
    </g>
  );
}

function Confirm() {
  return (
    <g className="confirm">
      <rect x="230" y="112" width="58" height="30" rx="15" />
      <path d="M253 127.5l4.2 4.2 8.6-9" />
    </g>
  );
}
