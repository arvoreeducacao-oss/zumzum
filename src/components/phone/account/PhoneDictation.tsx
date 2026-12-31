import { Suspense } from "react";
import { DictationPanel } from "../../DictationPanel";
import { PhonePaneSkeleton } from "../PhoneSkeleton";
import { PhonePane } from "./PhonePane";

export function PhoneDictation() {
  return (
    <PhonePane title="Ditado" description={'No computador, segure fn em qualquer app, fale e solte. O texto aparece onde está o cursor, já sem os "é" e "tipo". Toque duas vezes para ditar sem segurar.'} dataEl="ditado">
      <Suspense fallback={<PhonePaneSkeleton />}>
        <DictationPanel />
      </Suspense>
    </PhonePane>
  );
}
