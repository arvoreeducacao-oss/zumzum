import { describe, expect, it } from "vitest";
import { readableLabel } from "@/lib/linked-devices";

describe("linked device names", () => {
  it("turns the old app labels into the computer's system", () => {
    expect(readableLabel("app", "App em MacIntel")).toBe("Computador com Mac");
    expect(readableLabel("app", "App em Win32")).toBe("Computador com Windows");
    expect(readableLabel("app", "App em Linux x86_64")).toBe("Computador com Linux");
    expect(readableLabel("app", "App no computador")).toBe("Computador");
    expect(readableLabel("app", "App em computador")).toBe("Computador");
  });

  it("keeps names the computer or the browser gave itself", () => {
    expect(readableLabel("app", "notebook-lia · Linux")).toBe("notebook-lia · Linux");
    expect(readableLabel("web", "App em MacIntel")).toBe("App em MacIntel");
    expect(readableLabel("web", "Chrome no Mac")).toBe("Chrome no Mac");
  });
});
