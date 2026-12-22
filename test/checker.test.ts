import { describe, expect, it } from "vitest";
import { checkIngredient, checkServings } from "../src/checker.js";
import type { Ingredient } from "../src/schema.js";
import { RECIPES } from "../eval/recipes.js";

const chili = RECIPES[0].text;
const pasta = RECIPES[2].text;

const item = (over: Partial<Ingredient>): Ingredient => ({
  name: "ground beef",
  amount: 2,
  unit: "lbs",
  size: null,
  preparation: null,
  note: null,
  alternative: null,
  source_text: "2 lbs ground beef",
  ...over,
});

const rules = (raw: unknown, recipe: string = chili) => checkIngredient(raw, recipe).errors.map((e) => e.rule);

describe("checkIngredient", () => {
  it("passes a correct item and normalises the unit", () => {
    const r = checkIngredient(item({}), chili);
    expect(r.ok).toBe(true);
    expect(r.normalized.unit).toBe("lb");
  });

  it("rejects a quote that is not in the recipe word-for-word", () => {
    expect(rules(item({ source_text: "2 pounds of ground beef" }))).toContain("quote_not_in_recipe");
  });

  it("tolerates whitespace differences but not case changes", () => {
    expect(rules(item({ source_text: "2  lbs\nground beef" }))).toEqual([]);
    expect(rules(item({ source_text: "2 LBS GROUND BEEF" }))).toContain("quote_not_in_recipe");
  });

  it("rejects an amount that isn't written in the quote", () => {
    expect(rules(item({ amount: 3 }))).toContain("amount_not_in_quote");
  });

  it("rejects non-numeric or non-positive amounts", () => {
    expect(rules(item({ amount: "two" as unknown as number }))).toEqual(["schema"]);
    expect(rules(item({ amount: 0 }))).toContain("amount_not_number");
  });

  it("rejects a null amount when the quote states one", () => {
    expect(rules(item({ amount: null }))).toContain("amount_missing");
  });

  it("allows a null amount with a warning when none is written", () => {
    const r = checkIngredient(item({ name: "salt", amount: null, unit: null, source_text: "salt to taste" }), chili);
    expect(r.ok).toBe(true);
    expect(r.warnings[0]).toMatch(/no amount/);
  });

  it("ignores the alternative's number when checking a null main amount", () => {
    // "(2 if you like it hot)" must not make a null amount look wrong; but here amount is 1 and correct.
    const r = checkIngredient(
      item({
        name: "chili powder",
        amount: 1,
        unit: "tbsp",
        source_text: "1 tbsp chili powder (2 if you like it hot)",
        alternative: { name: null, amount: 2, unit: "tbsp", note: "if you like it hot", source_text: "2 if you like it hot" },
      }),
      chili,
    );
    expect(r.errors).toEqual([]);
  });

  it("rejects units that aren't real", () => {
    expect(rules(item({ name: "simmer", amount: 1, unit: "hr", source_text: "Simmer 1 hr" }))).toContain("unit_unknown");
  });

  it("rejects a real unit the quote doesn't use", () => {
    expect(rules(item({ unit: "kg" }))).toContain("unit_not_in_quote");
  });

  it("rejects a name that isn't in the quote", () => {
    expect(rules(item({ name: "pork" }))).toContain("name_not_in_quote");
  });

  it("allows an implied 1 for a written unit with no number ('pinch of salt')", () => {
    const pancakes = RECIPES[1].text;
    expect(rules(item({ name: "salt", amount: 1, unit: "pinch", source_text: "pinch of salt" }), pancakes)).toEqual([]);
  });

  it("does not let an invented unit justify an implied 1 ('parmesan?? lots')", () => {
    const r = rules(item({ name: "parmesan", amount: 1, unit: "lots", source_text: "parmesan?? lots" }), pasta);
    expect(r).toContain("unit_unknown");
    expect(r).toContain("amount_not_in_quote");
  });

  it("checks the alternative's quote and amount", () => {
    const garlic = (alternative: Ingredient["alternative"]) =>
      rules(item({ name: "garlic", amount: 3, unit: "cloves", source_text: "3 cloves garlic or 1 1/2 tsp jarred", alternative }), pasta);

    expect(garlic({ name: "jarred garlic", amount: 1.5, unit: "tsp", note: null, source_text: "2 tsp of jarred garlic" })).toEqual([
      "alt_quote_not_in_recipe",
      "alt_amount_not_in_quote",
    ]);
    expect(garlic({ name: "jarred garlic", amount: 2, unit: "tsp", note: null, source_text: "1 1/2 tsp jarred" })).toEqual([
      "alt_amount_not_in_quote",
    ]);
  });

  it("rejects an item the recipe says was taken out", () => {
    const cream = item({ name: "heavy cream", amount: null, unit: null, source_text: "heavy cream" });
    expect(rules(cream, pasta)).toEqual(["mentioned_as_removed"]);
    // Other ingredients in the same recipe are unaffected.
    expect(rules(item({ name: "parmesan", amount: null, unit: null, source_text: "parmesan" }), pasta)).toEqual([]);
    // "without" alone is not a removal.
    expect(rules(item({ name: "chicken", amount: 2, unit: "lbs", source_text: "2 lbs chicken" }), "2 lbs chicken without skin.")).toEqual([]);
  });

  it("rejects a quote that cuts a number in half", () => {
    // "2 tsp jarred" is a substring of "1 1/2 tsp jarred", but not a real quote of it.
    const r = rules(item({ name: "garlic", amount: 2, unit: "tsp", source_text: "2 tsp jarred" }), pasta);
    expect(r).toContain("quote_not_in_recipe");
    expect(rules(item({ name: "salt", amount: null, unit: null, source_text: "salt to taste" }))).toEqual([]);
    expect(rules(item({ name: "onion", amount: 1, unit: null, source_text: "1 onion diced" }))).toEqual([]);
  });

  it("reads fractions and words: 1 1/2, 1/4, half", () => {
    const garlic = item({
      name: "garlic",
      amount: 3,
      unit: "cloves",
      source_text: "3 cloves garlic or 1 1/2 tsp jarred",
      alternative: { name: "jarred garlic", amount: 1.5, unit: "tsp", note: null, source_text: "1 1/2 tsp jarred" },
    });
    expect(rules(garlic, pasta)).toEqual([]);
    expect(rules(item({ name: "olive oil", amount: 0.25, unit: "cup", source_text: "1/4 cup olive oil" }), pasta)).toEqual([]);
    expect(
      rules(item({ name: "spaghetti", amount: 0.5, unit: "box", source_text: "about half a box of spaghetti (8oz)" }), pasta),
    ).toEqual([]);
  });
});

describe("checkServings", () => {
  it("accepts a range copied from the recipe", () => {
    expect(checkServings({ min: 6, max: 8, unit: "servings", approximate: false, source_text: "Serves 6-8" }, chili).ok).toBe(true);
  });

  it("rejects numbers the recipe didn't state", () => {
    const r = checkServings({ min: 4, max: 4, unit: "servings", approximate: false, source_text: "Serves 6-8" }, chili);
    expect(r.errors.map((e) => e.rule)).toContain("servings_not_in_quote");
  });
});
