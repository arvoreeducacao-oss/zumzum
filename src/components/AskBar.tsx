"use client";

import { useEffect, useRef, useState } from "react";
import { CloseIcon, SendIcon, SparkIcon } from "./icons";
import { useAskTurns, useRecipes } from "./use-ask";

type AskBarProps = {
  endpoint: string;
  placeholder: string;
  answerTitle: string;
  beside?: React.ReactNode;
  after?: React.ReactNode;
  hidePanels?: boolean;
  onAsk?: () => void;
};

const STICK_TO_END_PX = 24;

export function AskBar({ endpoint, placeholder, answerTitle, beside, after, hidePanels = false, onAsk }: AskBarProps) {
  const [question, setQuestion] = useState("");
  const { turns, busy, ask: askTurn, dismiss } = useAskTurns(endpoint);
  const logRef = useRef<HTMLDivElement | null>(null);
  const stickToEnd = useRef(true);
  const { recipes, load: loadRecipes, save: keepRecipe, forget: dropRecipe } = useRecipes();
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [recipeNote, setRecipeNote] = useState<string | null>(null);

  const conversing = turns.length > 0;

  useEffect(() => {
    const log = logRef.current;
    if (log && stickToEnd.current) log.scrollTop = log.scrollHeight;
  }, [turns, hidePanels]);

  async function saveRecipe() {
    const prompt = question.trim();
    if (!prompt) return;
    setRecipeNote((await keepRecipe(prompt)) ?? "Receita salva, ela aparece quando você clica na caixa de pergunta");
  }

  async function forgetRecipe(recipeId: string) {
    const failure = await dropRecipe(recipeId);
    if (failure) setRecipeNote(failure);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    await ask(question.trim());
  }

  async function ask(text: string) {
    if (!text || busy) return;
    onAsk?.();
    setRecipesOpen(false);
    setRecipeNote(null);
    setQuestion("");
    stickToEnd.current = true;
    await askTurn(text);
  }

  function followScroll() {
    const log = logRef.current;
    if (log) stickToEnd.current = log.scrollHeight - log.scrollTop - log.clientHeight < STICK_TO_END_PX;
  }

  const panelClass = beside ? "answer wide" : "answer";
  const showRecipes = !hidePanels && recipesOpen && !conversing && !recipeNote && !question.trim() && recipes !== null && recipes.builtin.length + recipes.mine.length > 0;

  const form = (
    <form className="ask" data-el="perguntar" onSubmit={submit}>
      {beside ? null : <SparkIcon />}
      <label className="sr-only" htmlFor="pergunta-aveia">
        {placeholder}
      </label>
      <input
        id="pergunta-aveia"
        value={question}
        onChange={(event) => setQuestion(event.target.value)}
        onFocus={() => {
          setRecipesOpen(true);
          setRecipeNote(null);
          if (!recipes) void loadRecipes();
        }}
        onBlur={() => setRecipesOpen(false)}
        placeholder={placeholder}
        maxLength={2000}
        autoComplete="off"
      />
      {question.trim() && !busy ? (
        <button type="button" className="btn ghost xs" data-el="guardar-receita" onClick={() => void saveRecipe()}>
          Guardar
        </button>
      ) : null}
      <button type="submit" className="go" aria-label="Enviar a pergunta" disabled={busy || !question.trim()}>
        <SendIcon />
      </button>
    </form>
  );

  return (
    <>
      {showRecipes ? (
        <div className={`${panelClass} recipes`} data-el="receitas" role="group" aria-label="Receitas de pergunta">
          <p className="small muted">Receitas</p>
          <div className="chips" style={{ marginTop: 6 }}>
            {[...recipes.builtin, ...recipes.mine].map((recipe) => (
              <span key={recipe.id} className={recipe.builtin ? "chip" : "chip g"} data-el="receita">
                <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => void ask(recipe.prompt)} title={recipe.prompt}>
                  {recipe.title}
                </button>
                {recipe.builtin ? null : (
                  <button type="button" aria-label={`Tirar a receita ${recipe.title}`} onMouseDown={(event) => event.preventDefault()} onClick={() => void forgetRecipe(recipe.id)}>
                    ×
                  </button>
                )}
              </span>
            ))}
          </div>
          <p className="small muted" style={{ marginTop: 8 }}>
            Escreva uma pergunta e toque em Guardar para ela virar receita.
          </p>
        </div>
      ) : null}
      {!hidePanels && recipeNote && !conversing ? (
        <div className={panelClass} role="status" data-el="receita-aviso">
          <div className="row">
            <p className="small">{recipeNote}</p>
            <span className="sp" />
            <button type="button" className="icon-btn" aria-label="Fechar o aviso" onClick={() => setRecipeNote(null)}>
              <CloseIcon />
            </button>
          </div>
        </div>
      ) : null}
      {!hidePanels && conversing ? (
        <>
          <button type="button" className="note-fade" data-el="fundo-apagado" aria-label="Fechar a conversa" tabIndex={-1} onClick={dismiss} />
          <div className={`${panelClass} chat`} data-el="resposta">
            <div className="chat-head">
              <span>{answerTitle}</span>
              <button type="button" className="icon-btn" data-el="fechar-resposta" aria-label="Fechar a conversa" onClick={dismiss}>
                <CloseIcon />
              </button>
            </div>
            <div className="chat-log" ref={logRef} onScroll={followScroll} aria-live="polite">
              {turns.map((turn, index) => {
                const waiting = busy && index === turns.length - 1 && !turn.answer && !turn.failure;
                return (
                  <div className="chat-turn" key={turn.id}>
                    <p className="chat-asked" data-el="pergunta-feita">
                      {turn.question}
                    </p>
                    <div className="chat-reply" data-el="resposta-do-aveia">
                      <span className="chat-avatar" aria-hidden="true">
                        <SparkIcon />
                      </span>
                      <div className="chat-text">
                        {turn.failure ? (
                          <p role="alert" className="chat-failure">
                            {turn.failure}
                          </p>
                        ) : turn.answer ? (
                          turn.answer.split(/\n{2,}/).map((paragraph, paragraphIndex) => <p key={paragraphIndex}>{paragraph}</p>)
                        ) : waiting ? (
                          <p className="thinking" role="status">
                            <span className="dots" aria-hidden="true">
                              <i />
                              <i />
                              <i />
                            </span>
                            {endpoint === "/api/ask" ? "Procurando nas suas reuniões" : "Lendo a reunião"}
                          </p>
                        ) : (
                          <p>Não achei resposta. Tente perguntar de outro jeito.</p>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      ) : null}
      {beside || after ? (
        <div className={after ? "dock home-dock" : "dock"}>
          {beside}
          {form}
          {after}
        </div>
      ) : (
        form
      )}
    </>
  );
}
