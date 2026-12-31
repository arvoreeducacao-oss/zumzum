"use client";

import { LINK_BROWSER_HREF } from "../../BrowserGate";
import { useBrowserKeys } from "../../BrowserKeys";
import { otherBrowsers } from "@/lib/phone-settings";
import { settingsHref } from "@/lib/settings-items";
import { PhoneIcon } from "../PhoneIcon";
import { AccountRow } from "./AccountRow";

export function DeviceRows({ linkedBrowsers }: { linkedBrowsers: number }) {
  const { state, reload } = useBrowserKeys();
  const others = otherBrowsers(linkedBrowsers, state.kind === "linked");
  return (
    <>
      {state.kind === "failed" ? (
        <button type="button" className="ph-op" data-el="tentar-de-novo" onClick={reload}>
          <PhoneIcon name="device-mobile" />
          <span className="ph-grow">Este celular</span>
          <em>Tentar de novo</em>
        </button>
      ) : (
        <AccountRow
          href={state.kind === "unlinked" ? LINK_BROWSER_HREF : settingsHref("browsers")}
          icon="device-mobile"
          label="Este celular"
          value={state.kind === "unlinked" ? "Ligar" : state.kind === "linked" ? "Ligado" : null}
          dataEl="nav-este-celular"
        />
      )}
      <AccountRow href={settingsHref("browsers")} icon="browsers" label="Outros navegadores" value={others > 0 ? `${others}` : null} dataEl="nav-browsers" />
    </>
  );
}
