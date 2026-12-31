"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/client-api";
import { tourSteps, type TourFacts } from "@/lib/tour-steps";
import { useOrganization } from "./OrganizationProvider";
import { useOnPhoneScreen } from "./phone-screen";

type Box = { top: number; left: number; width: number; height: number };

const CARD_WIDTH = 360;
const GAP = 14;
const SPOT_PADDING = 6;

function visibleBox(target: string | null): Box | null {
  if (!target) return null;
  const element = document.querySelector<HTMLElement>(`[data-el="${target}"]`);
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  if (rect.right <= 0 || rect.left >= window.innerWidth) return null;
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
}

type Viewport = { width: number; height: number };

function cardPosition(box: Box | null, cardHeight: number, viewport: Viewport): React.CSSProperties {
  const viewportWidth = viewport.width;
  const viewportHeight = viewport.height;
  const width = Math.min(CARD_WIDTH, viewportWidth - 32);
  if (!box) return { width, left: (viewportWidth - width) / 2, top: Math.max(16, (viewportHeight - cardHeight) / 2) };
  const left = Math.min(Math.max(16, box.left + box.width / 2 - width / 2), viewportWidth - width - 16);
  const below = box.top + box.height + GAP;
  if (below + cardHeight <= viewportHeight - 16) return { width, left, top: below };
  const above = box.top - GAP - cardHeight;
  if (above >= 16) return { width, left, top: above };
  const besideLeft = box.left + box.width + GAP;
  if (besideLeft + width <= viewportWidth - 16) return { width, left: besideLeft, top: Math.max(16, Math.min(box.top, viewportHeight - cardHeight - 16)) };
  return { width, left, top: Math.max(16, viewportHeight - cardHeight - 16) };
}

export function WelcomeTour(props: Omit<TourFacts, "organizationName">) {
  const router = useRouter();
  const organization = useOrganization();
  const onPhone = useOnPhoneScreen();
  const titleId = useId();
  const bodyId = useId();
  const steps = useMemo(() => tourSteps({ ...props, organizationName: organization.name }, onPhone), [props, organization.name, onPhone]);
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(true);
  const [box, setBox] = useState<Box | null>(null);
  const [cardHeight, setCardHeight] = useState(220);
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const step = steps[index] ?? steps[0]!;
  const last = index === steps.length - 1;

  const finish = useCallback(() => {
    setOpen(false);
    void api("/api/preferences/tour", { method: "POST" }).catch(() => undefined);
    if (window.location.search.includes("tour=")) router.replace("/");
  }, [router]);

  useLayoutEffect(() => {
    const element = step.target ? document.querySelector<HTMLElement>(`[data-el="${step.target}"]`) : null;
    element?.scrollIntoView({ block: "nearest" });
    const measure = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
      setBox(visibleBox(step.target));
      if (cardRef.current) setCardHeight(cardRef.current.offsetHeight);
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [step]);

  useEffect(() => {
    cardRef.current?.querySelector<HTMLElement>("[data-tour-primary]")?.focus();
  }, [index]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish();
      }
      if (event.key === "ArrowRight" && !last) setIndex((current) => current + 1);
      if (event.key === "ArrowLeft" && index > 0) setIndex((current) => current - 1);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, last, index, finish]);

  if (!open || !viewport) return null;

  return (
    <div className="tour" data-el="tour">
      {box ? (
        <div
          className="tour-spot"
          aria-hidden="true"
          style={{ top: box.top - SPOT_PADDING, left: box.left - SPOT_PADDING, width: box.width + SPOT_PADDING * 2, height: box.height + SPOT_PADDING * 2 }}
        />
      ) : (
        <div className="tour-scrim" aria-hidden="true" />
      )}
      <div
        ref={cardRef}
        className="tour-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        style={cardPosition(box, cardHeight, viewport)}
        data-el={`tour-passo-${step.id}`}
      >
        <div className="tour-count">
          {index + 1} de {steps.length}
        </div>
        <h2 id={titleId} className="tour-title">
          {step.title}
        </h2>
        <p id={bodyId} className="tour-body">
          {step.body}
        </p>
        {step.action ? (
          <a href={step.action.href} className={step.action.main ? "btn primary tour-main-action" : "btn sm"} data-el="tour-acao" onClick={() => void api("/api/preferences/tour", { method: "POST" }).catch(() => undefined)}>
            {step.action.label}
          </a>
        ) : null}
        <div className="tour-nav">
          {last ? <span /> : (
            <button type="button" className="btn ghost sm" onClick={finish} data-el="tour-pular">
              Pular
            </button>
          )}
          <span className="sp" />
          {index > 0 ? (
            <button type="button" className="btn ghost sm" onClick={() => setIndex(index - 1)} data-el="tour-voltar">
              Voltar
            </button>
          ) : null}
          <button
            type="button"
            className={step.action?.main ? "btn sm" : "btn primary sm"}
            data-tour-primary
            data-el="tour-proximo"
            onClick={() => (last ? finish() : setIndex(index + 1))}
          >
            {last ? "Começar a usar" : "Próximo"}
          </button>
        </div>
      </div>
    </div>
  );
}
