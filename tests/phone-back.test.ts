import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { useGoBack } from "@/components/phone/use-back";

const router = vi.hoisted(() => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/ditado" }));

function Page({ take }: { take: (goBack: () => void) => void }) {
  take(useGoBack("/configuracoes"));
  return null;
}

afterEach(() => vi.unstubAllGlobals());

it("takes the place of a page opened from outside, so the next back does not return to it", () => {
  const root = { dataset: {} as Record<string, string> };
  vi.stubGlobal("document", { documentElement: root });
  const take = vi.fn<(goBack: () => void) => void>();
  renderToStaticMarkup(createElement(Page, { take }));

  take.mock.lastCall?.[0]();

  expect(router.replace).toHaveBeenCalledWith("/configuracoes");
  expect(router.push).not.toHaveBeenCalled();
  expect(router.back).not.toHaveBeenCalled();
  expect(root.dataset.nav).toBe("back");
});
