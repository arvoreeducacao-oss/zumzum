"use client";

import { type ReactNode, useEffect, useSyncExternalStore } from "react";
import { appDictation, appDictationView, followAppDictation, hasAppKeyboard, keyboardSteps } from "@/lib/app-dictation";
import { PhoneIcon } from "../PhoneIcon";
import { KeyboardGuide } from "./KeyboardGuide";

const nothing = () => null;

function useAppKeyboard(expected: boolean): boolean {
  return useSyncExternalStore(followAppDictation, hasAppKeyboard, () => expected);
}

export function WithoutAppKeyboard({ expected = false, children }: { expected?: boolean; children: ReactNode }) {
  return useAppKeyboard(expected) ? null : children;
}

export function PhoneKeyboard({ expected }: { expected: boolean }) {
  const offered = useAppKeyboard(expected);
  const view = useSyncExternalStore(followAppDictation, appDictationView, nothing);

  useEffect(() => {
    if (!offered) return;
    appDictation()?.open();
    return () => appDictation()?.close();
  }, [offered]);

  if (!offered) return null;

  const steps = keyboardSteps(view);
  const ready = steps.every((step) => step.done);
  const next = steps.find((step) => !step.done);

  return (
    <section className="ph-card ph-keyboard" aria-label="Ditado em qualquer app" data-el="ligar-teclado">
      <h2>Dite em qualquer app do iPhone</h2>
      {ready && view?.connected !== false ? (
        <p className="ph-state" role="status" data-el="teclado-ligado">
          <i className="ph-dot good" aria-hidden="true" />
          Tudo ligado
        </p>
      ) : null}
      <KeyboardGuide />
      {view?.keyboard ? <textarea className="field" rows={2} placeholder="Toque aqui para abrir o teclado" aria-label="Texto para experimentar o ditado" data-el="experimentar-ditado" /> : null}
      {ready ? null : (
        <>
          <ol className="ph-switches" aria-label="O que falta ligar">
            {steps.map((step, place) => (
              <li key={step.label} data-el={step.done ? "passo-feito" : "passo-pendente"}>
                <span className={step.done ? "k done" : "k"} aria-hidden="true">
                  {step.done ? <PhoneIcon name="check" size={16} /> : place + 1}
                </span>
                <span className="ph-grow">
                  {step.label}
                  {step.done ? <span className="sr-only">, ligado</span> : null}
                  {view && step === next ? <small>{step.detail}</small> : null}
                </span>
              </li>
            ))}
          </ol>
          <button type="button" className="ph-bt y" data-el="abrir-ajustes" onClick={() => appDictation()?.openSettings()}>
            Abrir os Ajustes
          </button>
        </>
      )}
      {view?.connected === false ? (
        <div className="ph-unlinked" role="alert" data-el="teclado-sem-conta">
          <p>O teclado não chegou à sua conta. Confira a internet.</p>
          <button type="button" className="ph-bt" data-el="ligar-de-novo" onClick={() => appDictation()?.open()}>
            Tentar de novo
          </button>
        </div>
      ) : null}
    </section>
  );
}
