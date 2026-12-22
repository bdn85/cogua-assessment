import type { Issue } from "./checker.js";

/**
 * Kept byte-stable (no dates, ids or per-request text) so it can be
 * prompt-cached once recipes are long enough to clear the cache minimum.
 */
export const EXTRACT_SYSTEM = `You turn messy, informal recipes into clean ingredient data.

Return one entry per ingredient the cook has to have on hand. For each:
- name: the ingredient itself, lower case ("kidney beans", "olive oil"). No amount, unit or preparation in the name.
- amount: the number the recipe writes, as a decimal (1 1/2 -> 1.5, 1/4 -> 0.25, "half" -> 0.5). If the recipe gives no amount ("salt to taste", "lots"), use null. Never invent or estimate an amount.
- unit: the unit the recipe writes ("lbs", "tbsp", "g", "ml", "can", "box", "cloves", "pinch"). Use null for a count of whole things ("2 eggs", "1 onion"). Never use a word like "lots", "some" or a time unit as a unit.
- size: a package size like "15 oz" in "1 (15 oz) can", else null.
- preparation: "diced", "drained", etc., else null.
- note: anything else a cook needs ("to taste", "not baking soda", "zest and juice"), else null.
- alternative: if the recipe offers a different amount or a substitute ("2 if you like it hot", "or 1 1/2 tsp jarred"), describe it, with its own verbatim source_text. Otherwise null. A warning like "(NOT soda)" is a note, not an alternative.
- source_text: copy the exact span of the recipe this ingredient came from, character for character, including the original spelling, case and punctuation. It must be findable in the recipe with a plain text search.

Rules:
- Only list ingredients the recipe actually uses. Skip steps ("Simmer 1 hr"), yields ("Serves 6-8") and anything the writer says they removed or left out.
- If one item supplies two parts ("zest of 1 lemon plus the juice"), list it once and put the parts in note.
- servings: only if the recipe states how many it serves or makes. Copy min/max exactly ("Serves 6-8" -> 6 and 8; "Makes about 12 pancakes" -> 12 and 12, unit "pancakes", approximate true). If it doesn't say, servings is null. Do not guess from the amounts.`;

export function extractUserMessage(recipe: string): string {
  return `<recipe>\n${recipe}\n</recipe>`;
}

export interface FailedItem {
  id: number;
  ingredient: unknown;
  errors: Issue[];
}

/**
 * The repair turn: the model sees the checker's exact error messages and only
 * the items that failed, so a retry costs a fraction of the first call.
 */
export function repairUserMessage(recipe: string, failed: FailedItem[]): string {
  const items = failed
    .map(
      (f) =>
        `id ${f.id}:\n${JSON.stringify(f.ingredient)}\nerrors:\n${f.errors.map((e) => `- ${e.message}`).join("\n")}`,
    )
    .join("\n\n");
  return `An automatic checker rejected some of the ingredients you extracted from this recipe.

<recipe>
${recipe}
</recipe>

<rejected>
${items}
</rejected>

For each rejected id, either return a corrected ingredient that fixes every listed error (action "replace"), or, if the item is not really an ingredient the recipe uses, action "remove". Re-read the recipe; source_text must be copied from it exactly, and amount and unit must be the ones written in that source_text. If no amount is written, amount is null.`;
}
