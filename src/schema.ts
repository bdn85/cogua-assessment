import { z } from "zod";

/**
 * What the model must return. The same Zod schema is sent to the API as a
 * structured-output format (so the JSON shape is guaranteed) and re-validated
 * locally by the checker (so nothing downstream trusts the wire blindly).
 *
 * The shape guarantees types; the checker's rules guarantee meaning.
 */

export const AlternativeSchema = z.object({
  name: z
    .string()
    .nullable()
    .describe("Name of the substitute if it differs from the main ingredient, e.g. 'jarred garlic'. Null if it is the same ingredient in a different amount."),
  amount: z.number().nullable().describe("Numeric amount of the alternative, or null if none is written."),
  unit: z.string().nullable().describe("Unit of the alternative, or null for a count of whole items."),
  note: z.string().nullable().describe("Condition for using the alternative, e.g. 'if you like it hot'."),
  source_text: z.string().describe("Exact, verbatim span of the recipe that states the alternative."),
});

export const IngredientSchema = z.object({
  name: z.string().describe("Ingredient name, lower case, without amount, unit or preparation, e.g. 'kidney beans'."),
  amount: z
    .number()
    .nullable()
    .describe("Numeric amount as written (fractions as decimals: 1 1/2 -> 1.5, half -> 0.5). Null only if the recipe gives no amount, e.g. 'salt to taste'."),
  unit: z
    .string()
    .nullable()
    .describe("Unit as written, e.g. 'tbsp', 'g', 'can', 'clove', 'pinch'. Null for a count of whole items (2 eggs, 1 onion)."),
  size: z.string().nullable().describe("Package size if written, e.g. '15 oz' in '1 (15 oz) can'."),
  preparation: z.string().nullable().describe("Preparation, e.g. 'diced', 'drained'."),
  note: z.string().nullable().describe("Anything else worth keeping, e.g. 'to taste', 'not baking soda', 'zest and juice'."),
  alternative: AlternativeSchema.nullable().describe("An alternative amount or substitute, if the recipe offers one."),
  source_text: z
    .string()
    .describe("The exact, verbatim span of the recipe this ingredient came from. Copy characters exactly; do not fix spelling or punctuation."),
});

export const ServingsSchema = z.object({
  min: z.number().describe("Lowest number of servings/items stated."),
  max: z.number().describe("Highest number stated; equal to min if a single number."),
  unit: z.string().describe("What is counted: 'servings' for 'Serves 6', or the item for 'Makes 12 pancakes'."),
  approximate: z.boolean().describe("True if the recipe hedges, e.g. 'about'."),
  source_text: z.string().describe("Exact, verbatim span the servings came from."),
});

export const ExtractionSchema = z.object({
  title: z.string().nullable(),
  ingredients: z.array(IngredientSchema),
  servings: ServingsSchema.nullable().describe("Null if the recipe does not say how many it serves or makes. Never guess."),
});

/** Repair responses only carry the items that failed, keyed by their id. */
export const RepairSchema = z.object({
  fixes: z.array(
    z.object({
      id: z.number().describe("The id of the ingredient being fixed, as given in the error list."),
      action: z.enum(["replace", "remove"]).describe("'replace' with a corrected ingredient, or 'remove' if it is not actually an ingredient."),
      ingredient: IngredientSchema.nullable().describe("The corrected ingredient when action is 'replace', otherwise null."),
    }),
  ),
});

export type Alternative = z.infer<typeof AlternativeSchema>;
export type Ingredient = z.infer<typeof IngredientSchema>;
export type Servings = z.infer<typeof ServingsSchema>;
export type Extraction = z.infer<typeof ExtractionSchema>;
export type Repair = z.infer<typeof RepairSchema>;
