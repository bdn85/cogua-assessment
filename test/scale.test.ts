import { describe, expect, it } from "vitest";
import { formatAmount, resolveBase, scaleIngredients } from "../src/scale.js";
import type { AcceptedIngredient } from "../src/pipeline.js";

const servings = (min: number, max: number, approximate = false) => ({
  min,
  max,
  unit: "servings",
  approximate,
  source_text: `Serves ${min === max ? min : `${min}-${max}`}`,
});

describe("resolveBase", () => {
  it("asks when the recipe says nothing", () => {
    const r = resolveBase(null);
    expect(r.status).toBe("ask");
  });

  it("asks when the recipe gives a range, offering each number", () => {
    const r = resolveBase(servings(6, 8));
    expect(r).toMatchObject({ status: "ask", suggestions: [6, 7, 8] });
  });

  it("uses a single stated number", () => {
    expect(resolveBase(servings(12, 12, true))).toMatchObject({ status: "ok", base: 12, source: "recipe", approximate: true });
  });

  it("uses the user's answer over anything else", () => {
    expect(resolveBase(null, 4)).toMatchObject({ status: "ok", base: 4, source: "user" });
  });
});

describe("scaleIngredients", () => {
  const base: AcceptedIngredient = {
    id: 0,
    fixedOnAttempt: 0,
    warnings: [],
    name: "olive oil",
    amount: 0.25,
    unit: "cup",
    size: null,
    preparation: null,
    note: null,
    alternative: null,
    source_text: "1/4 cup olive oil",
  };

  it("multiplies amounts and alternatives", () => {
    const [oil, garlic] = scaleIngredients(
      [
        base,
        { ...base, id: 1, name: "garlic", amount: 3, unit: "clove", alternative: { name: "jarred garlic", amount: 1.5, unit: "tsp", note: null, source_text: "1 1/2 tsp jarred" } },
      ],
      4,
      6,
    );
    expect(oil!.display).toBe("3/8 cup olive oil");
    expect(garlic!.scaledAmount).toBe(4.5);
    expect(garlic!.display).toBe("4 1/2 clove garlic (or 2 1/4 tsp jarred garlic)");
  });

  it("leaves items without an amount alone", () => {
    const [salt] = scaleIngredients([{ ...base, name: "salt", amount: null, unit: null, note: "to taste" }], 6, 12);
    expect(salt!.scaledAmount).toBeNull();
    expect(salt!.display).toBe("salt (to taste)");
  });
});

describe("formatAmount", () => {
  it.each([
    [0.5, "cup", "1/2"],
    [1.333, "cup", "1 1/3"],
    [2.999, "tbsp", "3"],
    [266.67, "g", "267"],
    [0.37, null, "3/8"],
    [1.17, "tsp", "1.17"],
  ])("%d %s -> %s", (n, unit, expected) => {
    expect(formatAmount(n, unit)).toBe(expected);
  });
});
