import { toneOf } from "@/lib/faces";
import type { PhonePerson } from "@/lib/phone-row";

const FACES_SHOWN = 3;
const TONE_CLASS: Record<string, string> = { c1: "", c2: " c2", c3: " c3", c4: " c4" };

export function PhoneFace({ person, className = "" }: { person: PhonePerson; className?: string }) {
  return (
    <span className={`ph-p${TONE_CLASS[toneOf(person.name)] ?? ""}${className}`}>
      {person.initials}
      {person.photoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={person.photoUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
      ) : null}
    </span>
  );
}

export function PhoneFaceRow({ people }: { people: PhonePerson[] }) {
  const shown = people.length > FACES_SHOWN ? people.slice(0, FACES_SHOWN - 1) : people;
  const rest = people.length - shown.length;
  if (shown.length === 0) return null;
  return (
    <span className="ph-faces" aria-hidden="true">
      {shown.map((person, index) => (
        <PhoneFace key={`${person.name}-${index}`} person={person} />
      ))}
      {rest > 0 ? <span className="ph-p c2">+{rest}</span> : null}
    </span>
  );
}

export function PhoneDuoFace({ people }: { people: PhonePerson[] }) {
  const [first, second] = people;
  return (
    <span className="ph-duo-face" aria-hidden="true">
      {first ? <PhoneFace person={first} className={second ? "" : " one"} /> : <span className="ph-p one" />}
      {second ? <PhoneFace person={second} /> : null}
    </span>
  );
}
