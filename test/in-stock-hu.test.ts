import { describe, expect, it } from "vitest";
import { CARD_EXTRACTOR_FN, passesInStock } from "../src/domain/catalog.js";
import type { Product } from "../src/domain/types.js";

/** A search card reduced to what the stock signal reads: its links and buttons. */
function fakeCard(code: string, ctas: string[]) {
  const els = ctas.map((t) => ({ textContent: t }));
  return {
    getAttribute: (a: string) => (a === "data-code" ? code : a === "data-id" ? "1" : null),
    textContent: ctas.join(" "),
    querySelector: () => null,
    querySelectorAll: (sel: string) => (sel === "a, button" ? els : []),
  };
}

function stockOf(ctas: string[]): boolean | null {
  const fn = new Function(`return (${CARD_EXTRACTOR_FN})`)() as (root: unknown) => Array<{ inStock: boolean | null }>;
  return fn({ querySelectorAll: () => [fakeCard("X", ctas)] })[0]!.inStock;
}

// alza.hu search cards, live 2026-12-20 (RTX 5070, póló, rtx 4090, airpods).
describe("in-stock signal on alza.hu cards", () => {
  it("'Kosárba' is purchasable, even next to the watch link every card carries", () => {
    expect(stockOf(["Kosárba", "Ár/Elérhetőség figyelése", "Összehasonlítás"])).toBe(true);
  });

  it("'Változat kiválasztása' (choose a variant) is purchasable", () => {
    expect(stockOf(["3 szín", "Változat kiválasztása", "Ár/Elérhetőség figyelése"])).toBe(true);
  });

  it("a standalone 'Figyelés' button is not purchasable", () => {
    expect(stockOf(["Figyelés", "Ár/Elérhetőség figyelése", "Összehasonlítás"])).toBe(false);
  });

  it("the watch link alone says nothing about stock", () => {
    expect(stockOf(["Ár/Elérhetőség figyelése", "Összehasonlítás"])).toBeNull();
  });

  it("in_stock: true keeps 'Kosárba' cards and drops 'Figyelés' cards", () => {
    // Same mapping as the catalog's card normalisation: true → "in stock", false → "not purchasable now".
    const p = (code: string, inStock: boolean | null) =>
      ({ code, name: code, availability: inStock === null ? undefined : inStock ? "in stock" : "not purchasable now" }) as unknown as Product;
    const kept = [p("A", stockOf(["Kosárba"])), p("B", stockOf(["Figyelés"]))].filter((x) => passesInStock(x, true));
    expect(kept.map((x) => x.code)).toEqual(["A"]);
  });
});
