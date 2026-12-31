import { randomUUID } from "node:crypto";
import type { RelayConnector } from "./connectors";

export const RELAY_POLL_MILLISECONDS = 25_000;
export const RELAY_ANSWER_MILLISECONDS = 30_000;
export const RELAY_ONLINE_MILLISECONDS = 40_000;
export const MAX_RELAY_QUEUE = 20;

export type RelayJob = { id: string; connector: RelayConnector; message: string };

export type RelayToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

type Pending = { userId: string; job: RelayJob; settle: (result: RelayToolResult | null) => void; timer: ReturnType<typeof setTimeout> };

type Waiter = (job: RelayJob | null) => void;

export class ConnectorRelay {
  private readonly waiters = new Map<string, Waiter[]>();
  private readonly queues = new Map<string, RelayJob[]>();
  private readonly pending = new Map<string, Pending>();
  private readonly seen = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  isOnline(userId: string): boolean {
    if ((this.waiters.get(userId)?.length ?? 0) > 0) return true;
    const last = this.seen.get(userId);
    return last !== undefined && this.now() - last < RELAY_ONLINE_MILLISECONDS;
  }

  next(userId: string, waitMillis: number = RELAY_POLL_MILLISECONDS, signal?: AbortSignal): Promise<RelayJob | null> {
    this.seen.set(userId, this.now());
    const queued = this.queues.get(userId);
    const job = queued?.shift();
    if (job) return Promise.resolve(job);
    return new Promise((resolve) => {
      const list = this.waiters.get(userId) ?? [];
      const waiter: Waiter = (found) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        const current = this.waiters.get(userId) ?? [];
        const rest = current.filter((candidate) => candidate !== waiter);
        if (rest.length > 0) this.waiters.set(userId, rest);
        else this.waiters.delete(userId);
        this.seen.set(userId, this.now());
        resolve(found);
      };
      const stop = () => waiter(null);
      const timer = setTimeout(stop, waitMillis);
      signal?.addEventListener("abort", stop, { once: true });
      list.push(waiter);
      this.waiters.set(userId, list);
    });
  }

  relay(userId: string, connector: RelayConnector, message: string, waitMillis: number = RELAY_ANSWER_MILLISECONDS): Promise<RelayToolResult | null> {
    if (!this.isOnline(userId)) return Promise.resolve(null);
    const job: RelayJob = { id: randomUUID(), connector, message };
    return new Promise((resolve) => {
      const settle = (result: RelayToolResult | null) => {
        const pending = this.pending.get(job.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(job.id);
        const queue = this.queues.get(userId);
        if (queue) {
          const rest = queue.filter((queued) => queued.id !== job.id);
          if (rest.length > 0) this.queues.set(userId, rest);
          else this.queues.delete(userId);
        }
        resolve(result);
      };
      const timer = setTimeout(() => settle(null), waitMillis);
      this.pending.set(job.id, { userId, job, settle, timer });
      const waiter = this.waiters.get(userId)?.[0];
      if (waiter) {
        waiter(job);
        return;
      }
      const queue = this.queues.get(userId) ?? [];
      if (queue.length >= MAX_RELAY_QUEUE) {
        settle(null);
        return;
      }
      queue.push(job);
      this.queues.set(userId, queue);
    });
  }

  answer(userId: string, jobId: string, result: RelayToolResult): boolean {
    const pending = this.pending.get(jobId);
    if (!pending || pending.userId !== userId) return false;
    pending.settle(result);
    return true;
  }
}

const holder = globalThis as typeof globalThis & { zumzumConnectorRelay?: ConnectorRelay };

export function connectorRelay(): ConnectorRelay {
  holder.zumzumConnectorRelay ??= new ConnectorRelay();
  return holder.zumzumConnectorRelay;
}

export function parseRelayToolResult(value: unknown): RelayToolResult | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { content?: unknown; isError?: unknown };
  if (!Array.isArray(record.content) || record.content.length === 0 || record.content.length > 20) return null;
  const content: RelayToolResult["content"] = [];
  for (const part of record.content) {
    const entry = part as { type?: unknown; text?: unknown };
    if (entry?.type !== "text" || typeof entry.text !== "string") return null;
    content.push({ type: "text", text: entry.text });
  }
  return record.isError === true ? { content, isError: true } : { content };
}
