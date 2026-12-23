import { describe, expect, it } from "vitest";
import { quantitiesIn, sameAmount } from "../src/quantity.js";
import { canonicalUnit, unitAppearsIn } from "../src/units.js";

describe("quantitiesIn", () => {
  it.each([
    ["2 lbs ground beef", [2]],
    ["1 (15 oz) can kidney beans", [1, 15]],
    ["1 1/2 tsp jarred", [1.5]],
    ["1/4 cup olive oil", [0.25]],
    ["200g flour", [200]],
    ["spaghetti (8oz)", [8]],
    ["about half a box", [0.5]],
    ["Serves 6-8", [6, 8]],
    ["1½ cups", [1.5]],
    ["0.5 l", [0.5]],
    ["salt to taste", []],
    ["parmesan?? lots", []],
  ])("%s -> %j", (text, expected) => {
    expect(quantitiesIn(text)).toEqual(expected);
  });

  it("compares amounts with float tolerance", () => {
    expect(sameAmount(1 / 3, 0.333)).toBe(true);
    expect(sameAmount(2 / 3, 0.67)).toBe(true);
    expect(sameAmount(1, 2)).toBe(false);
    // Found by a live fault-injection run: 201 used to pass for "200g".
    expect(sameAmount(200, 201)).toBe(false);
  });
});

describe("units", () => {
  it("normalises spellings to a canonical unit", () => {
    expect(canonicalUnit("lbs")).toBe("lb");
    expect(canonicalUnit("Tablespoons")).toBe("tbsp");
    expect(canonicalUnit("cloves")).toBe("clove");
  });

  it("rejects things that are not units", () => {
    expect(canonicalUnit("lots")).toBeUndefined();
    expect(canonicalUnit("hr")).toBeUndefined();
    expect(canonicalUnit("some")).toBeUndefined();
  });

  it("finds units glued to numbers but not inside words", () => {
    expect(unitAppearsIn("g", "200g flour")).toBe(true);
    expect(unitAppearsIn("oz", "spaghetti (8oz)")).toBe(true);
    expect(unitAppearsIn("g", "3 cloves garlic")).toBe(false);
    expect(unitAppearsIn("cup", "1 can crushed tomatoes")).toBe(false);
  });
});
