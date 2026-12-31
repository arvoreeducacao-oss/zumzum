"use client";

import { useCallback, useRef, useState } from "react";
import { recentAskHistory } from "@/lib/ask-history";
import { api, errorMessage } from "@/lib/client-api";
import type { Recipe } from "@/lib/recipes";

export type AskTurn = { id: number; question: string; answer: string; failure: string | null };

export type AskRecipes = { builtin: Recipe[]; mine: Recipe[] };

const ASK_FAILURE = "Não consegui responder agora. Tente de novo.";

export function useRecipes() {
  const [recipes, setRecipes] = useState<AskRecipes | null>(null);

  const load = useCallback(async () => {
    try {
      const payload = await api<{ builtin: Recipe[]; recipes: Recipe[] }>("/api/recipes");
      setRecipes({ builtin: payload.builtin, mine: payload.recipes });
    } catch {
      setRecipes({ builtin: [], mine: [] });
    }
  }, []);

  const save = useCallback(async (prompt: string): Promise<string | null> => {
    try {
      const { recipe } = await api<{ recipe: Recipe }>("/api/recipes", { body: { prompt } });
      setRecipes((current) => ({ builtin: current?.builtin ?? [], mine: [...(current?.mine ?? []), recipe] }));
      return null;
    } catch (caught) {
      return errorMessage(caught);
    }
  }, []);

  const forget = useCallback(async (recipeId: string): Promise<string | null> => {
    try {
      await api(`/api/recipes/${recipeId}`, { method: "DELETE" });
      setRecipes((current) => (current ? { ...current, mine: current.mine.filter((recipe) => recipe.id !== recipeId) } : current));
      return null;
    } catch (caught) {
      return errorMessage(caught);
    }
  }, []);

  return { recipes, load, save, forget };
}

export function useAskTurns(endpoint: string) {
  const [turns, setTurns] = useState<AskTurn[]>([]);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const nextTurnId = useRef(0);

  function changeTurn(id: number, change: (turn: AskTurn) => AskTurn) {
    setTurns((current) => current.map((turn) => (turn.id === id ? change(turn) : turn)));
  }

  async function ask(text: string) {
    setBusy(true);
    const history = recentAskHistory(turns.filter((turn) => !turn.failure && turn.answer.trim()));
    const id = nextTurnId.current++;
    setTurns((current) => [...current, { id, question: text, answer: "", failure: null }]);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: text, history }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const payload = (await response.json().catch(() => null)) as { message?: string } | null;
        changeTurn(id, (turn) => ({ ...turn, failure: payload?.message ?? ASK_FAILURE }));
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const piece = decoder.decode(value, { stream: true });
        changeTurn(id, (turn) => ({ ...turn, answer: turn.answer + piece }));
      }
    } catch {
      if (!controller.signal.aborted) changeTurn(id, (turn) => ({ ...turn, failure: ASK_FAILURE }));
    } finally {
      setBusy(false);
    }
  }

  function dismiss() {
    abortRef.current?.abort();
    setTurns([]);
  }

  return { turns, busy, ask, dismiss };
}
