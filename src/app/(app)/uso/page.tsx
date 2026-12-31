import { redirect } from "next/navigation";
import { settingsHref } from "@/lib/settings-items";

export default function UsagePage() {
  redirect(settingsHref("uso"));
}
