"use client";

import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";

type Toast = { id: number; text: string; action?: { label: string; run: () => void } };
type ShowToast = (toast: Omit<Toast, "id">) => void;

const ToastContext = createContext<ShowToast>(() => undefined);

const PLAIN_MS = 2_500;
const READING_MS_PER_CHAR = 65;
const ACTION_MS = 7_000;

export function usePhoneToast(): ShowToast {
  return useContext(ToastContext);
}

export function PhoneToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const sequence = useRef(0);
  const show = useCallback<ShowToast>((next) => {
    sequence.current += 1;
    setToast({ ...next, id: sequence.current });
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast((current) => (current?.id === toast.id ? null : current)), toast.action ? ACTION_MS : Math.max(PLAIN_MS, toast.text.length * READING_MS_PER_CHAR));
    return () => clearTimeout(timer);
  }, [toast]);
  const action = toast?.action;
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div aria-live="polite" role="status" className="ph-live">
        {toast ? (
          <div key={toast.id} className="ph-toast ph-glass" data-el="aviso">
            <span className="ph-grow">{toast.text}</span>
            {action ? (
              <button
                type="button"
                data-el="aviso-acao"
                onClick={() => {
                  setToast(null);
                  action.run();
                }}
              >
                {action.label}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </ToastContext.Provider>
  );
}
