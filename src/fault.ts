import type { Extraction, Repair } from "./schema.js";
import type { ModelCall, RecipeModel } from "./model.js";
import type { FailedItem } from "./prompts.js";

/**
 * Demo and test aid: corrupts the first extraction the way a model really
 * fails (a made-up amount, a non-unit, a paraphrased quote) so the checker
 * and the retry loop can be shown working on demand. Repairs pass straight
 * through to the real model, so the fix you see is genuine.
 */
export class FaultInjectingModel implements RecipeModel {
  readonly label: string;

  constructor(private readonly inner: RecipeModel) {
    this.label = `${inner.label} + injected faults`;
  }

  async extract(recipe: string): Promise<ModelCall<Extraction>> {
    const call = await this.inner.extract(recipe);
    if (!call.data) return call;
    return { ...call, data: corrupt(call.data) };
  }

  repair(recipe: string, failed: FailedItem[]): Promise<ModelCall<Repair>> {
    return this.inner.repair(recipe, failed);
  }
}

export function corrupt(extraction: Extraction): Extraction {
  const ingredients = structuredClone(extraction.ingredients);
  const withAmount = ingredients.filter((i) => i.amount !== null);
  // 1. A wrong number: amount no longer matches what the recipe says.
  if (withAmount[0]) withAmount[0].amount = withAmount[0].amount! + 1;
  // 2. Not a real unit.
  if (withAmount[1]) withAmount[1].unit = "lots";
  // 3. A paraphrased quote that isn't in the recipe.
  if (withAmount[2]) withAmount[2].source_text = `about ${withAmount[2].source_text.toUpperCase()}`;
  return { ...extraction, ingredients };
}
