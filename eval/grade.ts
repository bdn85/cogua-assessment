import type { RecipeResult } from "../src/pipeline.js";
import { resolveBase } from "../src/scale.js";
import { sameAmount } from "../src/quantity.js";
import { canonicalUnit } from "../src/units.js";
import type { Alternative, Ingredient } from "../src/schema.js";

/** Hand-written expected answer for one recipe (see eval/answers/*.json). */
export interface AnswerKey {
  id: string;
  notes: string;
  servings: { min: number; max: number } | null;
  scaling: "ok" | "ask";
  must_not_include: string[];
  ingredients: ExpectedIngredient[];
}

interface Reading {
  amount: number | null;
  unit: string | null;
  alternative: { amount: number | null; unit: string | null } | null;
}

interface ExpectedIngredient extends Reading {
  name: string;
  aliases: string[];
  source_contains: string;
  /** Other readings a careful human would also call correct. */
  accept?: Reading[];
}

export type Verdict = "correct" | "wrong" | "needs_review" | "missing";

export interface IngredientGrade {
  expected: string;
  verdict: Verdict;
  got: string | null;
  problems: string[];
}

export interface RecipeGrade {
  id: string;
  ingredients: IngredientGrade[];
  extras: string[];
  checks: { label: string; pass: boolean; detail: string }[];
  /** Field-level score: each expected ingredient is worth 5 points (found, amount, unit, alternative, quote). */
  points: number;
  maxPoints: number;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();

function containsWords(haystack: string, needle: string): boolean {
  return ` ${norm(haystack)} `.includes(` ${norm(needle)} `);
}

function nameMatches(got: string, expected: ExpectedIngredient): 0 | 1 | 2 {
  const names = [expected.name, ...expected.aliases];
  if (names.some((n) => norm(n) === norm(got))) return 2;
  if (names.some((n) => containsWords(got, n) || containsWords(n, got))) return 1;
  return 0;
}

const unitEq = (a: string | null, b: string | null) =>
  (a === null ? null : canonicalUnit(a) ?? a) === (b === null ? null : canonicalUnit(b) ?? b);
const amountEq = (a: number | null, b: number | null) => (a === null || b === null ? a === b : sameAmount(a, b));

function altEq(got: Alternative | null, want: Reading["alternative"]): boolean {
  if (want === null) return got === null;
  return got !== null && amountEq(got.amount, want.amount) && unitEq(got.unit, want.unit);
}

function readingProblems(got: Ingredient, want: Reading): string[] {
  const problems: string[] = [];
  if (!amountEq(got.amount, want.amount)) problems.push(`amount: expected ${want.amount}, got ${got.amount}`);
  if (!unitEq(got.unit, want.unit)) problems.push(`unit: expected ${want.unit}, got ${got.unit}`);
  if (!altEq(got.alternative, want.alternative)) {
    const fmt = (a: { amount: number | null; unit: string | null } | null) =>
      a ? `${a.amount ?? "?"} ${a.unit ?? ""}`.trim() : "none";
    problems.push(`alternative: expected ${fmt(want.alternative)}, got ${fmt(got.alternative)}`);
  }
  return problems;
}

export function describeIngredient(i: Pick<Ingredient, "amount" | "unit" | "name" | "alternative">): string {
  const main = [i.amount, i.unit, i.name].filter((x) => x !== null && x !== "").join(" ");
  const alt = i.alternative ? ` (alt: ${[i.alternative.amount, i.alternative.unit, i.alternative.name].filter((x) => x !== null).join(" ")})` : "";
  return main + alt;
}

export function grade(result: RecipeResult, key: AnswerKey): RecipeGrade {
  const unused = new Set(result.ingredients.map((_, idx) => idx));
  const reviewNames = result.needsReview.map((r) => {
    const last = [...r.history].reverse().find((h) => h.ingredient)?.ingredient as Partial<Ingredient> | undefined;
    return last?.name ?? "";
  });

  const ingredients: IngredientGrade[] = key.ingredients.map((want) => {
    // Prefer an exact name match, then a partial one.
    let best = -1;
    let bestScore = 0;
    for (const idx of unused) {
      const score = nameMatches(result.ingredients[idx]!.name, want);
      if (score > bestScore) [best, bestScore] = [idx, score];
    }
    if (best < 0) {
      const flagged = reviewNames.some((n) => n && nameMatches(n, want) > 0);
      return {
        expected: want.name,
        verdict: flagged ? "needs_review" : "missing",
        got: null,
        problems: [flagged ? "on the needs-a-look list" : "not extracted"],
      };
    }
    unused.delete(best);
    const got = result.ingredients[best]!;

    const readings: Reading[] = [want, ...(want.accept ?? [])];
    const problemSets = readings.map((r) => readingProblems(got, r));
    const problems = problemSets.reduce((a, b) => (b.length < a.length ? b : a));
    if (!got.source_text.includes(want.source_contains)) {
      problems.push(`quote: expected it to contain "${want.source_contains}", got "${got.source_text}"`);
    }
    return { expected: want.name, verdict: problems.length ? "wrong" : "correct", got: describeIngredient(got), problems };
  });

  const extras = [...unused].map((idx) => describeIngredient(result.ingredients[idx]!));

  const checks: RecipeGrade["checks"] = [];
  const allNames = result.ingredients.map((i) => i.name);
  const banned = key.must_not_include.filter((w) => allNames.some((n) => containsWords(n, w)));
  checks.push({
    label: "nothing invented",
    pass: banned.length === 0,
    detail: banned.length ? `included ${banned.join(", ")}` : `no ${key.must_not_include.join(" / ")}`,
  });

  const s = result.servings;
  const range = (r: { min: number; max: number }) => (r.min === r.max ? `${r.min}` : `${r.min}-${r.max}`);
  const servingsPass = key.servings === null ? s === null : s !== null && s.min === key.servings.min && s.max === key.servings.max;
  checks.push({
    label: "servings",
    pass: servingsPass,
    detail: `expected ${key.servings ? range(key.servings) : "none stated"}, got ${s ? `${range(s)} ${s.unit}` : "none"}`,
  });

  const scaling = resolveBase(result.servings).status;
  checks.push({
    label: "scaling",
    pass: scaling === key.scaling,
    detail: key.scaling === "ask" ? `must ask the user before scaling (it ${scaling === "ask" ? "asks" : "does not ask"})` : `scales from the recipe (it ${scaling === "ok" ? "does" : "asks instead"})`,
  });

  // 5 points per expected ingredient; each extra item costs a point.
  let points = 0;
  for (const g of ingredients) {
    if (g.verdict === "missing" || g.verdict === "needs_review") continue;
    points += 5 - Math.min(4, g.problems.length);
  }
  points = Math.max(0, points - extras.length);

  return { id: key.id, ingredients, extras, checks, points, maxPoints: key.ingredients.length * 5 };
}
