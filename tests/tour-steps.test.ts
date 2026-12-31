import { describe, expect, it } from "vitest";
import { tourSteps, type TourFacts } from "@/lib/tour-steps";

const facts: TourFacts = { organizationName: "Northwind", extensionConnected: false, calendar: "connected", elevenLabsOn: true, isAdmin: true, needsAiKey: true };

describe("steps of the welcome tour", () => {
  it("shows the same steps, in the same order, on the computer and on the phone", () => {
    for (const calendar of ["unavailable", "disconnected", "connected"] as const) {
      const ids = (onPhone: boolean) => tourSteps({ ...facts, calendar }, onPhone).map((step) => step.id);
      expect(ids(true)).toEqual(ids(false));
    }
  });

  it("never sends the phone to a place that only the computer has", () => {
    for (const calendar of ["disconnected", "connected"] as const) {
      for (const extensionConnected of [true, false]) {
        for (const isAdmin of [true, false]) {
          for (const step of tourSteps({ ...facts, calendar, extensionConnected, isAdmin }, true)) {
            expect(step.body).not.toMatch(/clique|barra lateral|no alto|Nova gravação|Gerenciar times/i);
          }
        }
      }
    }
  });

  it("points only at what exists on the phone home", () => {
    const targets = tourSteps(facts, true).map((step) => step.target);
    expect(targets).toEqual([null, "gravar", null, "abrir-agenda", "conta", "conta", null, "buscar", null]);
  });

  it("greets with the name of the organization", () => {
    expect(tourSteps(facts, false)[0]?.body).toContain("O ZumZum é o caderno de reuniões da Northwind.");
  });

  it("keeps the words of the computer", () => {
    const steps = tourSteps(facts, false);
    expect(steps.find((step) => step.id === "gravar")?.body).toContain("Clique em Nova gravação");
    expect(steps.at(-1)?.body).toContain("na barra lateral");
  });
});
