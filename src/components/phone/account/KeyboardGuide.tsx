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
const KEYBOARDS = ["Português", "Emoji", "ZumZum"];
const BARS = [14, 30, 46, 26, 52, 34, 20, 40, 24, 12];
const STEPS = ["Segure o globo", "Escolha ZumZum", "Toque no símbolo e fale"];
const SPOKEN = "Como ditar: segure o globo do teclado, escolha ZumZum, toque no símbolo no canto direito de cima e fale.";

export function KeyboardGuide() {
  return (
    <div className="ph-keys" role="img" aria-label={SPOKEN} data-el="como-abrir-o-teclado">
      <svg viewBox="0 0 300 180" aria-hidden="true">
        <g className="keys">
          {ROWS.flatMap(({ keys, left, top }) => Array.from({ length: keys }, (_, place) => <rect key={`${top}-${place}`} x={left + place * 29} y={top} width={KEY} height={KEY} rx="5" />))}
          {WIDE_KEYS.map(({ left, top, width }) => (
            <rect key={`${top}-${left}`} x={left} y={top} width={width} height={KEY} rx="5" />
          ))}
        </g>
        <g className="globe">
          <circle cx="24" cy="162" r="8" />
          <path d="M16 162h16M24 154c5 4.6 5 11.4 0 16M24 154c-5 4.6-5 11.4 0 16" />
        </g>
        <g className="sign">
          <path d="M269.2 14.6v3M272.8 11.5v9.2M276.4 8.5v15.2M280 12.3v7.5" />
          <circle cx="284" cy="16.1" r="2" />
        </g>
        <g className="wave">
          {BARS.map((height, place) => (
            <rect key={place} x={103 + place * 10} y={85 - height / 2} width="5" height={height} rx="2.5" style={{ animationDelay: `${place * -130}ms` }} />
          ))}
        </g>
        <g className="menu">
          <rect x="8" y="44" width="168" height="98" rx="14" />
          <rect className="chosen" x="12" y="108" width="160" height="30" rx="10" />
          {KEYBOARDS.map((name, place) => (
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
        {STEPS.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </div>
  );
}
