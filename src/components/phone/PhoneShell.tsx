"use client";

import { type ReactNode, Suspense, useEffect } from "react";
import { PhoneScreenContext } from "../phone-screen";
import { AppRecordsContext } from "./app-records";
import { PhoneToastProvider } from "./PhoneToast";
import { PhoneRecorderProvider } from "./recording/PhoneRecorder";
import { PhoneReminder } from "./recording/PhoneReminder";
import { RecordingLayer } from "./recording/RecordingLayer";
import { SealedPreviewsProvider } from "./SealedPreviews";
import { useNavigationTrail } from "./use-back";
import { useKeyboardInset } from "./use-keyboard-inset";
import { usePageEntrance } from "./use-page-entrance";

function useBackMark(): void {
  useEffect(() => {
    const root = document.documentElement;
    const back = () => {
      root.dataset.nav = "back";
    };
    const forward = () => {
      delete root.dataset.nav;
    };
    window.addEventListener("popstate", back);
    document.addEventListener("click", forward, true);
    return () => {
      window.removeEventListener("popstate", back);
      document.removeEventListener("click", forward, true);
      delete root.dataset.nav;
    };
  }, []);
}

export function PhoneShell({ remindsAgenda, appRecords, children }: { remindsAgenda: boolean; appRecords: boolean; children: ReactNode }) {
  useBackMark();
  useNavigationTrail();
  useKeyboardInset();
  usePageEntrance();
  return (
    <PhoneScreenContext value={true}>
      <div className="ph">
        <PhoneToastProvider>
          <SealedPreviewsProvider>
            <PhoneRecorderProvider>
              <AppRecordsContext value={appRecords}>{children}</AppRecordsContext>
              {remindsAgenda ? <PhoneReminder /> : null}
              <Suspense fallback={null}>
                <RecordingLayer />
              </Suspense>
            </PhoneRecorderProvider>
          </SealedPreviewsProvider>
        </PhoneToastProvider>
      </div>
    </PhoneScreenContext>
  );
}
