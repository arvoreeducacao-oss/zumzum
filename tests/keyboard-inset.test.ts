import { describe, expect, it } from "vitest";
import { keyboardInset } from "@/lib/keyboard-inset";

describe("keyboardInset", () => {
  it("asks for no room without a keyboard", () => {
    expect(keyboardInset({ windowHeight: 760, height: 760, offsetTop: 0, scale: 1, systemBar: 0 })).toEqual({ open: false, keys: 0, pan: 0 });
    expect(keyboardInset({ windowHeight: 760, height: 700, offsetTop: 0, scale: 1, systemBar: 0 })).toEqual({ open: false, keys: 0, pan: 0 });
  });

  it("lifts what sits at the bottom when the keyboard covers it", () => {
    expect(keyboardInset({ windowHeight: 760, height: 420, offsetTop: 0, scale: 1, systemBar: 0 })).toEqual({ open: true, keys: 340, pan: 0 });
  });

  it("lowers what sits at the top when the iPhone moves the visible area down", () => {
    expect(keyboardInset({ windowHeight: 760, height: 420, offsetTop: 340, scale: 1, systemBar: 0 })).toEqual({ open: true, keys: 0, pan: 340 });
    expect(keyboardInset({ windowHeight: 760, height: 420, offsetTop: 120.4, scale: 1, systemBar: 0 })).toEqual({ open: true, keys: 220, pan: 120 });
    expect(keyboardInset({ windowHeight: 760, height: 420, offsetTop: 310, scale: 1, systemBar: 0 })).toEqual({ open: true, keys: 30, pan: 310 });
  });

  it("follows the visible area even when only the small bar over a real keyboard shows", () => {
    expect(keyboardInset({ windowHeight: 760, height: 700, offsetTop: 60, scale: 1, systemBar: 0 })).toEqual({ open: false, keys: 0, pan: 60 });
  });

  it("adds the system bar that Chrome on Android leaves out while the keyboard is open", () => {
    expect(keyboardInset({ windowHeight: 806, height: 430, offsetTop: 0, scale: 1, systemBar: 23 })).toEqual({ open: true, keys: 399, pan: 0 });
    expect(keyboardInset({ windowHeight: 806, height: 806, offsetTop: 0, scale: 1, systemBar: 23 })).toEqual({ open: false, keys: 0, pan: 0 });
  });

  it("stays out of the way while the person zooms", () => {
    expect(keyboardInset({ windowHeight: 760, height: 380, offsetTop: 90, scale: 2, systemBar: 0 })).toEqual({ open: false, keys: 0, pan: 0 });
  });
});
