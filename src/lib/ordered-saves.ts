export type SaveOutcome<Value> = { kind: "saved" } | { kind: "replaced" } | { kind: "failed"; lastSaved: Value | undefined; error: unknown };

export class OrderedSaves<Value> {
  private readonly turns = new Map<string, number>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly saved = new Map<string, Value>();

  async save(key: string, value: Value, send: () => Promise<unknown>): Promise<SaveOutcome<Value>> {
    const turn = (this.turns.get(key) ?? 0) + 1;
    this.turns.set(key, turn);
    const sent = (this.queues.get(key) ?? Promise.resolve()).then(async () => {
      await send();
      this.saved.set(key, value);
    });
    this.queues.set(
      key,
      sent.catch(() => undefined),
    );
    try {
      await sent;
      return { kind: this.turns.get(key) === turn ? "saved" : "replaced" };
    } catch (error) {
      if (this.turns.get(key) !== turn) return { kind: "replaced" };
      return { kind: "failed", lastSaved: this.saved.get(key), error };
    }
  }
}
