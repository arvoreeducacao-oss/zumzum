import { toneOf, visiblePeople } from "@/lib/faces";
import type { MeetingParticipant } from "@/lib/meeting-participants";
import { Avatar } from "./Avatar";

function Person({ person }: { person: MeetingParticipant }) {
  return <Avatar initials={person.initials} avatarUrl={person.photoUrl} className={person.isViewer ? "av me" : `av ${toneOf(person.name)}`} title={person.name} />;
}

type FaceProps = { people: MeetingParticipant[]; total?: number; className?: string };

export function GroupFace({ people, total, className }: FaceProps) {
  const { shown, rest } = visiblePeople(people, total);
  const count = Math.max(1, shown.length + (rest > 0 ? 1 : 0));
  return (
    <span className={className ? `face n${count} ${className}` : `face n${count}`} aria-hidden="true">
      {shown.map((person, index) => (
        <Person key={`${person.name}-${index}`} person={person} />
      ))}
      {rest > 0 ? <span className="av rest">+{rest}</span> : null}
    </span>
  );
}

export function PeopleRow({ people, total, className }: FaceProps) {
  const { shown, rest } = visiblePeople(people, total);
  if (shown.length === 0) return null;
  return (
    <span className={className ? `people ${className}` : "people"} aria-hidden="true">
      {shown.map((person, index) => (
        <Person key={`${person.name}-${index}`} person={person} />
      ))}
      {rest > 0 ? <span className="av rest">+{rest}</span> : null}
    </span>
  );
}

export function LeadFace({ people }: { people: MeetingParticipant[] }) {
  const lead = people[0];
  if (!lead) return null;
  return (
    <span className="lead-face" aria-hidden="true">
      <Person person={lead} />
      {people.length > 1 ? <span className="lead-face-more">+{people.length - 1}</span> : null}
    </span>
  );
}
