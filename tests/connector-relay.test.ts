import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectorRelay, parseRelayToolResult, RELAY_ONLINE_MILLISECONDS } from "@/lib/connector-relay";

const CONNECTOR = { id: "c1", clientName: "Pólen", signature: "assinatura" };
const RESULT = { content: [{ type: "text" as const, text: "{\"title\":\"ok\"}" }] };

describe("connector relay", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not wait when the app never asked for work", async () => {
    const relay = new ConnectorRelay();
    expect(relay.isOnline("lia")).toBe(false);
    expect(await relay.relay("lia", CONNECTOR, "{}")).toBeNull();
  });

  it("hands the question to the waiting app and the answer back to the caller", async () => {
    const relay = new ConnectorRelay();
    const polled = relay.next("lia", 25_000);
    expect(relay.isOnline("lia")).toBe(true);
    const asked = relay.relay("lia", CONNECTOR, "{\"method\":\"tools/call\"}");
    const job = await polled;
    expect(job).toMatchObject({ connector: CONNECTOR, message: "{\"method\":\"tools/call\"}" });
    expect(relay.answer("caio", job!.id, RESULT)).toBe(false);
    expect(relay.answer("lia", job!.id, RESULT)).toBe(true);
    expect(await asked).toEqual(RESULT);
    expect(relay.answer("lia", job!.id, RESULT)).toBe(false);
  });

  it("queues the question for an app that polled a moment ago", async () => {
    const relay = new ConnectorRelay();
    const first = relay.next("lia", 1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await first).toBeNull();
    const asked = relay.relay("lia", CONNECTOR, "{}");
    const job = await relay.next("lia", 1_000);
    expect(job).not.toBeNull();
    relay.answer("lia", job!.id, RESULT);
    expect(await asked).toEqual(RESULT);
  });

  it("gives up when the app does not answer and forgets an app that stopped polling", async () => {
    const relay = new ConnectorRelay();
    const polled = relay.next("lia", 25_000);
    const asked = relay.relay("lia", CONNECTOR, "{}", 30_000);
    await polled;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await asked).toBeNull();
    await vi.advanceTimersByTimeAsync(RELAY_ONLINE_MILLISECONDS);
    expect(relay.isOnline("lia")).toBe(false);
  });

  it("stops waiting for work when the app hangs up", async () => {
    const relay = new ConnectorRelay();
    const controller = new AbortController();
    const polled = relay.next("lia", 25_000, controller.signal);
    controller.abort();
    expect(await polled).toBeNull();
  });

  it("accepts only text answers", () => {
    expect(parseRelayToolResult(RESULT)).toEqual(RESULT);
    expect(parseRelayToolResult({ content: [{ type: "text", text: "x" }], isError: true })).toEqual({ content: [{ type: "text", text: "x" }], isError: true });
    expect(parseRelayToolResult({ content: [{ type: "image", data: "x" }] })).toBeNull();
    expect(parseRelayToolResult({ content: [] })).toBeNull();
    expect(parseRelayToolResult("texto")).toBeNull();
  });
});
