import { Suspense } from "react";
import { TemplatesPanel } from "../../TemplatesScreen";
import { PhonePaneSkeleton } from "../PhoneSkeleton";
import { PhonePane } from "./PhonePane";

export function PhoneTemplates({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <PhonePane title="Modelos de nota" dataEl="modelos">
      <Suspense fallback={<PhonePaneSkeleton />}>
        <TemplatesPanel searchParams={searchParams} />
      </Suspense>
    </PhonePane>
  );
}
