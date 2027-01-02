import { headers } from "next/headers";
import { Suspense } from "react";
import { isToolsAppUserAgent } from "@/lib/app-recorder";
import { DictationPanel } from "../../DictationPanel";
import { PhonePaneSkeleton } from "../PhoneSkeleton";
import { PhoneKeyboard, WithoutAppKeyboard } from "./PhoneKeyboard";
import { PhonePane } from "./PhonePane";

export async function PhoneDictation() {
  const userAgent = (await headers()).get("user-agent") ?? "";
  const expected = isToolsAppUserAgent(userAgent) && /iPhone|iPad/.test(userAgent);
  return (
    <PhonePane
      title="Ditado"
      description={<WithoutAppKeyboard expected={expected}>{'No computador, segure fn em qualquer app, fale e solte. O texto aparece onde está o cursor, já sem os "é" e "tipo". Toque duas vezes para ditar sem segurar.'}</WithoutAppKeyboard>}
      dataEl="ditado"
    >
      <PhoneKeyboard expected={expected} />
      <Suspense fallback={<PhonePaneSkeleton />}>
        <DictationPanel inPhoneApp={expected} />
      </Suspense>
    </PhonePane>
  );
}
