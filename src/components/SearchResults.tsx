import Link from "next/link";
import { shortDayLabel } from "@/lib/format";
import type { MeetingSearch } from "@/lib/meeting-search";
import { sealedTitle } from "@/lib/sealed-view";
import { Highlight } from "./Highlight";
import { MeetingSourceIcon } from "./MeetingSourceIcon";

export function SearchResults({ search, now }: { search: MeetingSearch; now: Date }) {
  return (
    <div className="hits" data-el="resultados">
      {search.groups.map((group) => (
        <section key={group.match} className="hits-group" aria-label={group.label}>
          <h2 className="cap">{group.label}</h2>
          {group.results.map((result) => (
            <Link key={result.item.id} href={`/n/${result.item.id}`} className="item hit" data-el={`resultado-${group.match}`}>
              <MeetingSourceIcon source={result.item.source} />
              <div>
                <div className="t">
                  <Highlight text={result.item.sealed ? sealedTitle(result.item.startedAt) : result.item.title || "Sem título"} query={search.query} />
                </div>
                {result.snippet ? (
                  <div className="s">
                    {result.speaker ? `${result.speaker}: ` : ""}
                    <Highlight text={result.snippet} query={search.query} />
                  </div>
                ) : null}
              </div>
              <span className="h">{shortDayLabel(result.item.startedAt, now)}</span>
            </Link>
          ))}
        </section>
      ))}
    </div>
  );
}
