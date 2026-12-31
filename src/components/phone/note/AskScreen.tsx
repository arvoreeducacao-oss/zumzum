"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { haptic } from "@/lib/haptics";
import { InlineText } from "../../InlineText";
import type { useAskTurns, useRecipes } from "../../use-ask";
import { useDialogKeyboard } from "../../use-dialog-keyboard";
import { PhoneIcon } from "../PhoneIcon";
import { RecordingWave } from "../recording/RecordingWave";
import { usePhoneToast } from "../PhoneToast";

const QUESTION_MAX_CHARS = 2000;
const BULLET = /^\s*[-*•]\s+/;

function Answer({ text }: { text: string }) {
  return (
    <>
      {text.split(/\n{2,}/).map((block, index) => {
        const lines = block.split("\n").filter((line) => line.trim() !== "");
        const [first] = lines;
        if (first && lines.every((line) => BULLET.test(line))) {
          return (
            <ul key={index}>
              {lines.map((line, position) => (
                <li key={position}>
                  <InlineText text={line.replace(BULLET, "")} />
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p key={index}>
            <InlineText text={block} />
          </p>
        );
      })}
    </>
  );
}

type AskScreenProps = {
  title: string;
  reading: string;
  leavesOut?: string | null;
  asking: ReturnType<typeof useAskTurns>;
  recipes: ReturnType<typeof useRecipes>;
  onClose: () => void;
};

export function AskScreen({ title, reading, leavesOut = null, asking, recipes, onClose }: AskScreenProps) {
  const toast = usePhoneToast();
  const screenRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [question, setQuestion] = useState("");
  const { turns, busy } = asking;
  const { recipes: known, load } = recipes;
  const saved = new Set((known?.mine ?? []).map((recipe) => recipe.prompt));
  useDialogKeyboard(screenRef, onClose);

  useEffect(() => {
    if (!known) void load();
  }, [known, load]);

  useEffect(() => {
    if (turns.length > 0) endRef.current?.scrollIntoView({ block: "end" });
  }, [turns]);

  function ask(text: string) {
    const clean = text.trim();
    if (!clean || busy) return;
    haptic("tap");
    setQuestion("");
    void asking.ask(clean);
  }

  async function keep(prompt: string) {
    const failure = await recipes.save(prompt);
    haptic(failure ? "wrong" : "done");
    toast({ text: failure ?? "Pergunta guardada" });
  }

  async function forget(id: string) {
    const failure = await recipes.forget(id);
    if (failure) toast({ text: failure });
  }

  return (
    <div ref={screenRef} className="ph-ask-screen" role="dialog" aria-modal="true" aria-label={title} data-el="perguntar">
      <header className="ph-nav">
        <button type="button" className="ph-back ph-glass" aria-label="Voltar" data-el="fechar-resposta" onClick={onClose}>
          <PhoneIcon name="caret-left" />
        </button>
        {turns.length > 0 ? (
          <p className="ph-cut">{title}</p>
        ) : null}
      </header>
      <div className="ph-ask-body">
        {turns.length === 0 ? (
          <>
            <div className="ph-head">
              <p>{title}</p>
              <h1>O que você quer saber?</h1>
              {leavesOut ? <p>{leavesOut}</p> : null}
            </div>
            <div className="ph-group-box" data-el="receitas">
              {(known?.builtin ?? []).map((recipe) => (
                <button key={recipe.id} type="button" className="ph-op" data-el="receita" onClick={() => ask(recipe.prompt)}>
                  <PhoneIcon name="chat-circle-text" />
                  <span className="ph-grow">{recipe.title}</span>
                </button>
              ))}
            </div>
            {known && known.mine.length > 0 ? (
              <>
                <h2 className="ph-sec">Suas perguntas</h2>
                <div className="ph-group-box">
                  {known.mine.map((recipe) => (
                    <div key={recipe.id} className="ph-op both">
                      <button type="button" className="ph-grow" data-el="receita-sua" onClick={() => ask(recipe.prompt)}>
                        <PhoneIcon name="star" />
                        <span className="ph-grow">{recipe.title}</span>
                      </button>
                      <button type="button" className="ph-hit" aria-label={`Tirar a pergunta ${recipe.title}`} onClick={() => void forget(recipe.id)}>
                        <PhoneIcon name="x" size={18} />
                      </button>
                    </div>
                  ))}
                </div>
              </>
            ) : null}
          </>
        ) : (
          <div className="ph-talk" aria-live="polite">
            {leavesOut ? <p className="ph-left-out">{leavesOut}</p> : null}
            {turns.map((turn, index) => {
              const waiting = busy && index === turns.length - 1 && !turn.answer && !turn.failure;
              return (
                <div key={turn.id}>
                  <p className="ph-asked" data-el="pergunta-feita">
                    {turn.question}
                  </p>
                  <div className="ph-answer" data-el="resposta">
                    {turn.failure ? (
                      <p role="alert" className="bad">
                        {turn.failure}
                      </p>
                    ) : turn.answer ? (
                      <Answer text={turn.answer} />
                    ) : waiting ? (
                      <p className="ph-reading" role="status">
                        <RecordingWave through="browser" hearing still={false} short />
                        {reading}
                      </p>
                    ) : (
                      <p>Não achei resposta. Tente perguntar de outro jeito.</p>
                    )}
                    {turn.answer && !(busy && index === turns.length - 1) && !saved.has(turn.question) ? (
                      <button type="button" className="ph-keep" data-el="guardar-receita" onClick={() => void keep(turn.question)}>
                        <PhoneIcon name="star" size={18} />
                        Guardar a pergunta
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
            <div ref={endRef} className="ph-talk-end" />
          </div>
        )}
      </div>
      <form
        className="ph-ask"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          ask(question);
        }}
      >
        <input
          type="text"
          className="ph-glass"
          data-el="campo-pergunta"
          aria-label="Escreva a pergunta"
          placeholder="Escreva a pergunta"
          maxLength={QUESTION_MAX_CHARS}
          autoComplete="off"
          enterKeyHint="send"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <button type="submit" className="ph-glass" aria-label="Enviar a pergunta" disabled={busy || !question.trim()} data-el="enviar-pergunta">
          <PhoneIcon name="arrow-up" />
        </button>
      </form>
    </div>
  );
}
