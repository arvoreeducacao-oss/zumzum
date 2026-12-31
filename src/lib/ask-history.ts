export const ASK_HISTORY_LIMITS = { turns: 8, answerChars: 6000 } as const;

export type AskTurn = { question: string; answer: string };

export function recentAskHistory(turns: AskTurn[]): AskTurn[] {
  return turns.slice(-ASK_HISTORY_LIMITS.turns).map((turn) => ({ question: turn.question, answer: turn.answer.slice(0, ASK_HISTORY_LIMITS.answerChars) }));
}
