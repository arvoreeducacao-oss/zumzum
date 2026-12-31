import { describe, expect, it } from "vitest";
import { organization } from "@/lib/organization";

describe("the organization the screens talk about", () => {
  it("speaks of the company when nothing is configured", () => {
    expect(organization({})).toEqual({ name: "empresa", emailExample: "nome@exemplo.com", phoneApp: "app" });
    expect(organization({ AVEIA_ORG_NAME: "  " }).name).toBe("empresa");
  });

  it("uses the configured name and the first allowed domain", () => {
    expect(organization({ AVEIA_ORG_NAME: " Northwind ", ALLOWED_DOMAINS: "northwind.example,other.example", AVEIA_PHONE_APP_NAME: " Pocket " })).toEqual({
      name: "Northwind",
      emailExample: "nome@northwind.example",
      phoneApp: "Pocket",
    });
  });
});
