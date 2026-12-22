import { describe, expect, it } from "vitest";
import { processRecipe } from "../src/pipeline.js";
import { ReplayModel, type Recording } from "../src/replay.js";
import { MemoryLogger } from "../src/log.js";
import { RECIPES } from "../eval/recipes.js";
import type { Ingredient } from "../src/schema.js";

const pancakes = RECIPES[1].text;
const usage = { input_tokens: 1000, output_tokens: 500 };
const model = "claude-opus-5-5";

const flour: Ingredient = {
  name: "flour",
  amount: 200,
  unit: "g",
  size: null,
  preparation: null,
  note: null,
  alternative: null,
  source_text: "200g flour",
};
const badEggs: Ingredient = { ...flour, name: "eggs", amount: 3, unit: null, source_text: "2 eggs" };
const goodEggs: Ingredient = { ...badEggs, amount: 2 };

function recording(repairs: Recording["repairs"]): Recording {
  return {
    source: "scripted",
    model,
    extract: {
      data: { title: "Pancakes", ingredients: [flour, badEggs], servings: null },
      model,
      usage,
      stopReason: "end_turn",
    },
    repairs,
  };
}

const repair = (ingredient: Ingredient) => ({
  data: { fixes: [{ id: 1, action: "replace" as const, ingredient }] },
  model,
  usage,
  stopReason: "end_turn",
});

describe("processRecipe", () => {
  it("sends failures back with the error and accepts the fix", async () => {
    const logger = new MemoryLogger();
    const r = await processRecipe(pancakes, new ReplayModel(recording([repair(goodEggs)])), { logger });

    expect(r.ingredients.map((i) => [i.name, i.fixedOnAttempt])).toEqual([
      ["flour", 0],
      ["eggs", 1],
    ]);
    expect(r.needsReview).toEqual([]);
    const sent = logger.events.find((e) => e.kind === "repair")?.sent as { errors: string[] }[];
    expect(sent[0]!.errors[0]).toMatch(/amount 3 is not written/);
  });

  it("gives up after 2 retries and puts the item on the needs-a-look list", async () => {
    const r = await processRecipe(pancakes, new ReplayModel(recording([repair(badEggs), repair(badEggs), repair(goodEggs)])));

    expect(r.ingredients.map((i) => i.name)).toEqual(["flour"]);
    expect(r.needsReview).toHaveLength(1);
    expect(r.needsReview[0]!.history).toHaveLength(3); // first try + 2 retries
    expect(r.totals.calls).toBe(3); // the 3rd scripted repair is never requested
  });

  it("logs cost from token usage", async () => {
    const r = await processRecipe(pancakes, new ReplayModel(recording([repair(goodEggs)])));
    // 2 calls x (1000 in x $4/M + 500 out x $20/M) = 2 x $0.014
    expect(r.totals.costUsd).toBeCloseTo(0.028, 6);
  });

  it("stops retrying once the per-recipe spend cap is hit", async () => {
    const r = await processRecipe(pancakes, new ReplayModel(recording([repair(goodEggs)])), { maxCostUsd: 0.01 });
    expect(r.totals.calls).toBe(1);
    expect(r.needsReview[0]!.reason).toMatch(/spend cap/);
  });

  it("refuses oversized input before spending anything", async () => {
    await expect(processRecipe("x".repeat(9000), new ReplayModel(recording([])))).rejects.toThrow(/limit/);
  });
});
