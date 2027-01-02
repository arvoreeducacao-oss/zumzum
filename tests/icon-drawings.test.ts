import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { drawings, filledDrawings, type Shape } from "@/components/icon-drawings";
import { PHONE_DRAWINGS, PHONE_ICON_PATHS } from "@/components/phone/icon-paths";

const everyDrawing: [string, readonly Shape[]][] = [...Object.entries(drawings), ...Object.entries(filledDrawings).map(([name, shapes]): [string, readonly Shape[]] => [`${name} filled`, shapes])];

describe("the drawn icons", () => {
  it.each(everyDrawing)("%s has shapes that can be seen, each one once", (_name, shapes) => {
    expect(shapes.every(({ d, line, solid }) => d.startsWith("M") && Boolean(line || solid))).toBe(true);
    expect(new Set(shapes.map(({ d }) => d)).size).toBe(shapes.length);
  });

  it("the phone has one source for each icon", () => {
    expect(Object.keys(PHONE_DRAWINGS).filter((name) => name in PHONE_ICON_PATHS)).toEqual([]);
  });

  it("every icon of the desktop app stays inside its box of 16", () => {
    const source = readFileSync("desktop/app/ui/icons.slint", "utf8");
    const glyphs = Array.from(source.matchAll(/out property <string> ([\w-]+): "([^"]+)"/g), ([, name = "", path = ""]) => ({ name, path }));
    expect(glyphs.length).toBeGreaterThan(40);
    const places = (path: string) => Array.from(path.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g), ([, x = "", y = ""]) => [Number(x), Number(y)]).flat();
    expect(glyphs.filter(({ path }) => places(path).some((at) => at < 0 || at > 16)).map(({ name }) => name)).toEqual([]);
  });
});
