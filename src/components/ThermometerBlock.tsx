import { THERMOMETER_LEVEL_LABELS, thermometerGroups, thermometerHeading, type Thermometer, type ThermometerLevel } from "@/lib/notes/thermometer";

export function ThermometerDot({ level }: { level: ThermometerLevel }) {
  const label = thermometerHeading(level);
  return <span className={`thermo-dot ${level}`} role="img" aria-label={label} title={label} data-el="termometro-ponto" />;
}

export function ThermometerBlock({ thermometer }: { thermometer: Thermometer }) {
  return (
    <section className="thermo" data-el="termometro" data-level={thermometer.level} aria-label="Termômetro da conversa">
      <h3 className="thermo-head">
        <span className={`thermo-dot ${thermometer.level}`} aria-hidden="true" />
        Termômetro: <span className={`thermo-label ${thermometer.level}`}>{THERMOMETER_LEVEL_LABELS[thermometer.level]}</span>
      </h3>
      {thermometer.reason ? <p className="thermo-reason">{thermometer.reason}</p> : null}
      {thermometerGroups(thermometer).map((group) => (
        <div key={group.kind} className="thermo-group" data-el={`termometro-${group.kind}`}>
          <h4>{group.title}</h4>
          <ul>
            {group.items.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
