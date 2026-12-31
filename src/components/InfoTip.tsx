import { HelpIcon } from "@/components/icons";

export function InfoTip({ text, align = "center" }: { text: string; align?: "center" | "end" }) {
  return (
    <span className={align === "end" ? "info-tip end" : "info-tip"} tabIndex={0} role="note" aria-label={text} data-tip={text}>
      <HelpIcon />
    </span>
  );
}
