import { IngredientSchema, type Alternative, type Ingredient, type Servings } from "./schema.js";
import { hasQuantity, quantitiesIn, sameAmount } from "./quantity.js";
import { canonicalUnit, unitAppearsIn } from "./units.js";

/**
 * Deterministic rules that run after the model. No AI here: every rule is a
 * plain function of (recipe text, extracted item), so a failure is always
 * explainable and the same input always gets the same verdict.
 *
 * Errors block an item (it goes back to the model, then to "needs a look").
 * Warnings are shown to the user but don't block.
 */

export type RuleId =
  | "schema"
  | "quote_not_in_recipe"
  | "quote_empty"
  | "name_empty"
  | "name_not_in_quote"
  | "amount_not_number"
  | "amount_not_in_quote"
  | "amount_missing"
  | "unit_unknown"
  | "unit_not_in_quote"
  | "alt_quote_not_in_recipe"
  | "alt_amount_not_in_quote"
  | "alt_unit_unknown"
  | "mentioned_as_removed"
  | "servings_quote_not_in_recipe"
  | "servings_not_in_quote"
  | "servings_range_invalid";

export interface Issue {
  rule: RuleId;
  message: string;
}

export interface CheckResult {
  ok: boolean;
  errors: Issue[];
  warnings: string[];
  /** The item with units normalised to canonical spellings (only meaningful when ok). */
  normalized: Ingredient;
}

/** Collapse runs of whitespace so a line break in a pasted recipe doesn't fail a quote. */
export function normalizeSpace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Characters that continue a word or a number ("1/2", "0.5"). */
const TOKEN_CHAR = /[A-Za-z0-9/.]/;

/**
 * The quote must appear in the recipe exactly (same characters, same case) and
 * must not start or end mid-token: "2 tsp" is not a valid quote of
 * "1 1/2 tsp", and "2 lbs" is not a valid quote of "12 lbs".
 */
export function quoteInRecipe(quote: string, recipe: string): boolean {
  const q = normalizeSpace(quote);
  const r = normalizeSpace(recipe);
  if (q.length === 0) return false;
  const startsInToken = /^[A-Za-z0-9]/.test(q);
  const endsInToken = /[A-Za-z0-9]$/.test(q);
  for (let at = r.indexOf(q); at !== -1; at = r.indexOf(q, at + 1)) {
    const before = r[at - 1] ?? " ";
    const after = r[at + q.length] ?? " ";
    if (startsInToken && TOKEN_CHAR.test(before)) continue;
    // A trailing "." is sentence punctuation, not part of a number.
    if (endsInToken && TOKEN_CHAR.test(after) && !(after === "." && !/\d/.test(r[at + q.length + 1] ?? ""))) continue;
    return true;
  }
  return false;
}

function stem(word: string): string {
  return word.replace(/(es|s)$/, "");
}

/** At least one meaningful word of the name is written in the quote ("eggs" matches "egg"). */
function nameInQuote(name: string, quote: string): boolean {
  const quoteWords = quote.toLowerCase().match(/[a-z]+/g) ?? [];
  const quoteStems = new Set(quoteWords.map(stem));
  const nameWords = (name.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => w.length >= 3);
  return nameWords.some((w) => quoteStems.has(stem(w)) || quote.toLowerCase().includes(w));
}

/**
 * The amount must be one of the numbers written in the quote.
 * The one exception is an implied single unit ("pinch of salt" -> 1 pinch),
 * allowed only when the quote has no number at all and the unit is written.
 */
function amountGrounded(amount: number, unit: string | null, quote: string): boolean {
  const written = quantitiesIn(quote);
  if (written.some((q) => sameAmount(q, amount))) return true;
  const canonical = unit === null ? undefined : canonicalUnit(unit);
  return written.length === 0 && amount === 1 && canonical !== undefined && unitAppearsIn(canonical, quote);
}

function checkUnit(
  unit: string | null,
  quote: string,
  prefix: "" | "alt_",
  errors: Issue[],
): string | null {
  if (unit === null) return null;
  const canonical = canonicalUnit(unit);
  if (!canonical) {
    errors.push({
      rule: prefix === "" ? "unit_unknown" : "alt_unit_unknown",
      message: `unit "${unit}" is not a recognised unit (use a real unit such as g, ml, tbsp, cup, can, or null for a count of whole items)`,
    });
    return unit;
  }
  if (prefix === "" && !unitAppearsIn(canonical, quote)) {
    errors.push({
      rule: "unit_not_in_quote",
      message: `unit "${unit}" is not written in the quoted text "${quote}"`,
    });
  }
  return canonical;
}

function checkAlternative(alt: Alternative, recipe: string, errors: Issue[]): Alternative {
  if (!quoteInRecipe(alt.source_text, recipe)) {
    errors.push({
      rule: "alt_quote_not_in_recipe",
      message: `alternative quote "${alt.source_text}" is not in the recipe word-for-word`,
    });
  }
  if (alt.amount !== null && !amountGrounded(alt.amount, alt.unit, alt.source_text)) {
    errors.push({
      rule: "alt_amount_not_in_quote",
      message: `alternative amount ${alt.amount} is not written in its quote "${alt.source_text}"`,
    });
  }
  const unit = checkUnit(alt.unit, alt.source_text, "alt_", errors);
  return { ...alt, unit };
}

export function checkIngredient(raw: unknown, recipe: string): CheckResult {
  // Rule 0: shape. Structured outputs guarantee this on the wire, but the
  // checker re-validates so it never depends on the transport being right.
  const parsed = IngredientSchema.safeParse(raw);
  if (!parsed.success) {
    const message = parsed.error.issues.map((i) => `${i.path.join(".") || "item"}: ${i.message}`).join("; ");
    return {
      ok: false,
      errors: [{ rule: "schema", message: `wrong shape: ${message}` }],
      warnings: [],
      normalized: raw as Ingredient,
    };
  }

  const item = parsed.data;
  const errors: Issue[] = [];
  const warnings: string[] = [];
  const quote = item.source_text;

  // Rule 1: the quoted text is actually in the recipe.
  if (normalizeSpace(quote) === "") {
    errors.push({ rule: "quote_empty", message: "source_text is empty" });
  } else if (!quoteInRecipe(quote, recipe)) {
    errors.push({
      rule: "quote_not_in_recipe",
      message: `quoted text "${quote}" does not appear in the recipe word-for-word`,
    });
  }

  // Rule 1b: the recipe doesn't say this item was taken out.
  const removal = removalPhraseAround(quote, recipe);
  if (removal) {
    errors.push({
      rule: "mentioned_as_removed",
      message: `the recipe says "${removal}" in the same sentence as "${quote}", so it may not be used; remove it unless the recipe still uses it`,
    });
  }

  // Rule 2: the name is real and comes from the quote.
  if (item.name.trim() === "") {
    errors.push({ rule: "name_empty", message: "name is empty" });
  } else if (!nameInQuote(item.name, quote)) {
    errors.push({
      rule: "name_not_in_quote",
      message: `name "${item.name}" is not written in the quoted text "${quote}"`,
    });
  }

  // Rule 3: amounts are numbers, and the number is the one the recipe wrote.
  if (item.amount !== null) {
    if (!Number.isFinite(item.amount) || item.amount <= 0) {
      errors.push({ rule: "amount_not_number", message: `amount ${item.amount} must be a positive number` });
    } else if (!amountGrounded(item.amount, item.unit, quote)) {
      errors.push({
        rule: "amount_not_in_quote",
        message: `amount ${item.amount} is not written in the quoted text "${quote}"`,
      });
    }
  } else if (hasQuantity(stripParentheticals(quote))) {
    errors.push({
      rule: "amount_missing",
      message: `amount is null but the quoted text "${quote}" states a quantity`,
    });
  } else {
    warnings.push(`no amount given ("${quote}"); kept as-is and not scaled`);
  }

  // Rule 4: units are real units, and the unit is the one the recipe wrote.
  const unit = checkUnit(item.unit, quote, "", errors);

  const alternative = item.alternative ? checkAlternative(item.alternative, recipe, errors) : null;

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    normalized: { ...item, unit, alternative },
  };
}

/**
 * Phrases that say an ingredient was taken out ("the original had heavy
 * cream but i cut it"). Kept to strong, specific phrases: "without" is
 * deliberately absent because "chicken without skin" is still chicken.
 */
const REMOVAL_PHRASES = [
  "cut it",
  "cut that",
  "cut them",
  "left it out",
  "left out",
  "leave it out",
  "leave out",
  "omit",
  "omitted",
  "original had",
  "originally had",
  "no longer",
  "don't use",
  "do not use",
  "skip it",
];

/** Returns the removal phrase found in the same sentence as the quote, if any. */
export function removalPhraseAround(quote: string, recipe: string): string | null {
  const q = normalizeSpace(quote).toLowerCase();
  if (!q) return null;
  const sentences = normalizeSpace(recipe).toLowerCase().split(/(?<=[.!?])\s+/);
  for (const sentence of sentences) {
    if (!sentence.includes(q)) continue;
    const found = REMOVAL_PHRASES.find((p) => new RegExp(`\\b${p}\\b`).test(sentence));
    if (found) return found;
  }
  return null;
}

/**
 * "1 tbsp chili powder (2 if you like it hot)": the "2" belongs to the
 * alternative, so it must not count as a stated amount for the null-amount
 * rule. Only the null-amount rule uses this.
 */
function stripParentheticals(s: string): string {
  return s.replace(/\([^)]*\)/g, " ");
}

export interface ServingsCheck {
  ok: boolean;
  errors: Issue[];
}

export function checkServings(servings: Servings, recipe: string): ServingsCheck {
  const errors: Issue[] = [];
  if (!quoteInRecipe(servings.source_text, recipe)) {
    errors.push({
      rule: "servings_quote_not_in_recipe",
      message: `servings quote "${servings.source_text}" is not in the recipe word-for-word`,
    });
  }
  const written = quantitiesIn(servings.source_text);
  for (const n of [servings.min, servings.max]) {
    if (!written.some((q) => sameAmount(q, n))) {
      errors.push({
        rule: "servings_not_in_quote",
        message: `servings number ${n} is not written in "${servings.source_text}"`,
      });
    }
  }
  if (!(servings.min > 0) || servings.max < servings.min) {
    errors.push({ rule: "servings_range_invalid", message: `servings range ${servings.min}-${servings.max} is invalid` });
  }
  return { ok: errors.length === 0, errors };
}
