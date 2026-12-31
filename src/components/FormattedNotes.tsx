import { notesBlocks } from "@/lib/notes-blocks";
import { InlineText } from "./InlineText";

export function FormattedNotes({ text }: { text: string }) {
  return (
    <div className="formatted-notes">
      {notesBlocks(text).map((block, index) => {
        switch (block.kind) {
          case "gap":
            return <div key={index} className="formatted-notes-gap" aria-hidden="true" />;
          case "bullets":
            return (
              <ul key={index}>
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>
                    <InlineText text={item} />
                  </li>
                ))}
              </ul>
            );
          case "numbers":
            return (
              <ol key={index} start={block.start}>
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>
                    <InlineText text={item} />
                  </li>
                ))}
              </ol>
            );
          default:
            return (
              <p key={index}>
                <InlineText text={block.text} />
              </p>
            );
        }
      })}
    </div>
  );
}
