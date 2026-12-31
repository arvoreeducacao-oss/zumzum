import type { Metadata } from "next";
import { DictationPanel } from "@/components/DictationPanel";
import { PhoneDictation } from "@/components/phone/account/PhoneDictation";
import { requireCurrentUser, usesPhoneLayout } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Ditado" };

export default async function DictationPage() {
  await requireCurrentUser();
  if (await usesPhoneLayout()) return <PhoneDictation />;
  return (
    <main className="main">
      <div className="body">
        <div className="col note">
          <h1>Ditado</h1>
          <p className="muted" style={{ marginTop: 8 }}>
            Segure <kbd>fn</kbd> em qualquer app, fale e solte. O texto aparece onde está o cursor, já sem os &quot;é&quot; e &quot;tipo&quot;. Toque duas vezes para ditar sem segurar.
          </p>
          <DictationPanel />
        </div>
      </div>
    </main>
  );
}
