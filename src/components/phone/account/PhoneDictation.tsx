import { headers } from "next/headers";
import { Suspense } from "react";
import { expectedKeyboardPhone } from "@/lib/app-dictation";
import { DictationPanel } from "../../DictationPanel";
import { PhonePaneSkeleton } from "../PhoneSkeleton";
import { PhoneKeyboard, WithoutAppKeyboard } from "./PhoneKeyboard";
import { PhonePane } from "./PhonePane";

export async function PhoneDictation() {
  const expected = expectedKeyboardPhone((await headers()).get("user-agent") ?? "");
  return (
    <PhonePane
      title="Ditado"
      description={<WithoutAppKeyboard expected={expected}>{'No computador, segure fn em qualquer app, fale e solte. O texto aparece onde está o cursor, já sem os "é" e "tipo". Toque duas vezes para ditar sem segurar.'}</WithoutAppKeyboard>}
      dataEl="ditado"
    >
      <PhoneKeyboard expected={expected} />
      <Suspense fallback={<PhonePaneSkeleton />}>
        <DictationPanel phone={expected} />
      </Suspense>
    </PhonePane>
  );
}
