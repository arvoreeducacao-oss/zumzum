"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { browserLabel, LinkRefused } from "@/lib/browser-link";
import { askToLink, BrowserUnlinked, cancelLinking, followLink, type PendingLink } from "@/lib/browser-session";
import { vaultAvailable } from "@/lib/browser-vault";
import { ApiError } from "@/lib/client-api";
import { loadSodium, type SodiumApi } from "@/lib/web-seal";
import { type LinkedPlace, useBrowserKeys } from "./BrowserKeys";
import { useOrganization } from "./OrganizationProvider";

const POLL_MS = 2000;
export const FIRST_ATTEMPTS = 3;

export type LinkStage =
  | { kind: "starting" }
  | { kind: "waiting" }
  | { kind: "code"; code: string; attemptsLeft: number }
  | { kind: "linked" }
  | { kind: "ended"; title: string; detail: string };

function endedBy(error: unknown, place: LinkedPlace): LinkStage {
  if (error instanceof ApiError && error.code === "no-key") return { kind: "ended", title: "Esta conta ainda não tem chave", detail: `Abra o ZumZum no seu computador primeiro. Ele cria a chave da conta, e depois você liga este ${place}.` };
  if (error instanceof ApiError && error.code === "link-open") return { kind: "ended", title: "Já tem um pedido aberto", detail: "Outro aparelho está pedindo a chave agora. Termine ou cancele esse pedido no app e peça de novo aqui." };
  if (error instanceof ApiError && error.status === 429) return { kind: "ended", title: "Muitos pedidos seguidos", detail: "Espere alguns minutos e peça de novo." };
  if (error instanceof LinkRefused) return { kind: "ended", title: "A chave não foi aceita", detail: error.message };
  if (error instanceof BrowserUnlinked) return { kind: "ended", title: "O pedido foi cancelado", detail: "O pedido saiu do servidor. Peça de novo." };
  return { kind: "ended", title: "Não consegui terminar agora", detail: "Confira a internet e peça de novo." };
}

type Asked = { sodium: SodiumApi; link: PendingLink };

type SharedRequest = { round: number; asked: Promise<Asked>; holders: number; dropTimer: ReturnType<typeof setTimeout> | null };

let shared: SharedRequest | null = null;

function takeRequest(round: number, phoneApp: string | undefined): Promise<Asked> {
  if (shared && shared.round === round) {
    if (shared.dropTimer) clearTimeout(shared.dropTimer);
    shared.dropTimer = null;
    shared.holders += 1;
    return shared.asked;
  }
  const asked = loadSodium().then(async (sodium) => ({ sodium, link: await askToLink(sodium, browserLabel(navigator.userAgent, phoneApp)) }));
  shared = { round, asked, holders: 1, dropTimer: null };
  return asked;
}

function releaseRequest(round: number, settled: boolean): void {
  const current = shared;
  if (!current || current.round !== round) return;
  current.holders -= 1;
  if (current.holders > 0) return;
  current.dropTimer = setTimeout(() => {
    if (shared !== current) return;
    shared = null;
    if (!settled) void current.asked.then(({ sodium, link }) => cancelLinking(sodium, link), () => undefined);
  }, 200);
}

const GONE: LinkStage = { kind: "ended", title: "O pedido foi cancelado", detail: "O código foi digitado errado 3 vezes ou o pedido foi recusado no app. Peça de novo." };
const EXPIRED: LinkStage = { kind: "ended", title: "O pedido venceu", detail: "O app do computador não respondeu a tempo. Abra o ZumZum no seu computador e peça de novo." };
const CLOCK_SLACK_MS = 30_000;

function goneStage(expiresAt: string): LinkStage {
  return Date.now() + CLOCK_SLACK_MS >= Date.parse(expiresAt) ? EXPIRED : GONE;
}

export function useBrowserLink(email: string) {
  const { place, toolsApp, reload } = useBrowserKeys();
  const organization = useOrganization();
  const phoneApp = toolsApp ? organization.phoneApp : undefined;
  const [stage, setStage] = useState<LinkStage>({ kind: "starting" });
  const [label, setLabel] = useState(`este ${place}`);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const pendingRef = useRef<{ sodium: SodiumApi; link: PendingLink } | null>(null);

  useEffect(() => {
    let live = true;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (next: LinkStage) => {
      settled = true;
      if (!live) return;
      pendingRef.current = null;
      setStage(next);
    };
    const poll = async () => {
      const pending = pendingRef.current;
      if (!live || !pending) return;
      try {
        const step = await followLink(pending.sodium, pending.link, email);
        if (!live) return;
        if (step.kind === "gone") return finish(goneStage(pending.link.expiresAt));
        if (step.kind === "linked") {
          finish({ kind: "linked" });
          reload();
          return;
        }
        setStage(step.kind === "code" ? step : { kind: "waiting" });
        timer = setTimeout(() => void poll(), POLL_MS);
      } catch (error) {
        finish(endedBy(error, place));
      }
    };
    if (!vaultAvailable()) {
      queueMicrotask(() => finish({ kind: "ended", title: `Este ${place} não guarda a chave`, detail: toolsApp ? "Ele não deixa o ZumZum guardar dados no aparelho. Abra o ZumZum pelo navegador do celular." : "Ele não deixa o ZumZum guardar dados no aparelho. Abra fora da janela anônima ou use outro navegador." }));
      return () => {
        live = false;
      };
    }
    takeRequest(round, phoneApp).then(
      (asked) => {
        if (!live) return;
        setLabel(browserLabel(navigator.userAgent, phoneApp));
        pendingRef.current = asked;
        setExpiresAt(asked.link.expiresAt);
        setStage({ kind: "waiting" });
        timer = setTimeout(() => void poll(), POLL_MS);
      },
      (error: unknown) => finish(endedBy(error, place)),
    );
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      pendingRef.current = null;
      releaseRequest(round, settled);
    };
  }, [email, place, toolsApp, phoneApp, reload, round]);

  const cancel = useCallback(() => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending) void cancelLinking(pending.sodium, pending.link);
    shared = null;
  }, []);

  const again = useCallback(() => {
    setStage({ kind: "starting" });
    setRound((value) => value + 1);
  }, []);

  return { place, stage, label, expiresAt, cancel, again };
}
