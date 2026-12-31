import { describe, expect, it } from "vitest";
import { OrderedSaves } from "@/lib/ordered-saves";

function step() {
  let finish: () => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return { promise, finish, fail };
}

describe("saves that follow the order of the taps", () => {
  it("sends the second one only after the first one ends", async () => {
    const saves = new OrderedSaves<boolean>();
    const first = step();
    const sent: string[] = [];
    const one = saves.save("t1", true, () => {
      sent.push("one");
      return first.promise;
    });
    const two = saves.save("t1", false, async () => void sent.push("two"));
    await Promise.resolve();
    expect(sent).toEqual(["one"]);
    first.finish();
    expect(await one).toEqual({ kind: "replaced" });
    expect(await two).toEqual({ kind: "saved" });
    expect(sent).toEqual(["one", "two"]);
  });

  it("does not let an old failure undo the newer choice", async () => {
    const saves = new OrderedSaves<boolean>();
    const first = step();
    const one = saves.save("t1", true, () => first.promise);
    const two = saves.save("t1", false, async () => undefined);
    first.fail(new Error("offline"));
    expect(await one).toEqual({ kind: "replaced" });
    expect(await two).toEqual({ kind: "saved" });
  });

  it("gives back the last value that was really saved", async () => {
    const saves = new OrderedSaves<boolean>();
    const failing = () => Promise.reject(new Error("offline"));
    expect(await saves.save("t1", true, failing)).toMatchObject({ kind: "failed", lastSaved: undefined });
    await saves.save("t1", true, async () => undefined);
    expect(await saves.save("t1", false, failing)).toMatchObject({ kind: "failed", lastSaved: true });
    expect(await saves.save("t2", false, failing)).toMatchObject({ kind: "failed", lastSaved: undefined });
  });
});
