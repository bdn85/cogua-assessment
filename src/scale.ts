import type { Servings } from "./schema.js";
import type { AcceptedIngredient } from "./pipeline.js";
import { METRIC_UNITS } from "./units.js";

/**
 * Scaling needs a base: how many the recipe makes as written. We only take
 * that from the recipe when it states one number. No servings, or a range
 * like "Serves 6-8", means we ask; picking 7 would be a guess.
 */
export type BaseResolution =
  | { status: "ok"; base: number; unit: string; source: "recipe" | "user"; approximate: boolean }
  | { status: "ask"; question: string; suggestions: number[]; unit: string };

export function resolveBase(servings: Servings | null, userBase?: number): BaseResolution {
  const unit = servings?.unit ?? "servings";
  if (userBase !== undefined) {
    if (!(userBase > 0)) throw new Error("Base servings must be a positive number.");
    return { status: "ok", base: userBase, unit, source: "user", approximate: false };
  }
  if (!servings) {
    return {
      status: "ask",
      question: "This recipe doesn't say how many it serves. How many does it serve as written?",
      suggestions: [],
      unit,
    };
  }
  if (servings.min !== servings.max) {
    const suggestions = [];
    for (let n = servings.min; n <= servings.max; n++) suggestions.push(n);
    return {
      status: "ask",
      question: `The recipe says "${servings.source_text}". Which number should scaling start from?`,
      suggestions,
      unit,
    };
  }
  return { status: "ok", base: servings.min, unit, source: "recipe", approximate: servings.approximate };
}

export interface ScaledIngredient extends AcceptedIngredient {
  scaledAmount: number | null;
  scaledAlternativeAmount: number | null;
  display: string;
}

export function scaleIngredients(items: AcceptedIngredient[], base: number, target: number): ScaledIngredient[] {
  if (!(base > 0) || !(target > 0)) throw new Error("Servings must be positive numbers.");
  const factor = target / base;
  return items.map((item) => {
    const scaledAmount = item.amount === null ? null : item.amount * factor;
    const scaledAlternativeAmount =
      item.alternative?.amount == null ? null : item.alternative.amount * factor;
    return { ...item, scaledAmount, scaledAlternativeAmount, display: describe(item, scaledAmount, scaledAlternativeAmount) };
  });
}

function describe(item: AcceptedIngredient, amount: number | null, altAmount: number | null): string {
  const parts: string[] = [];
  if (amount !== null) parts.push(formatAmount(amount, item.unit));
  if (item.unit) parts.push(item.unit);
  if (item.size) parts.push(`(${item.size})`);
  parts.push(item.name);
  if (item.preparation) parts.push(`, ${item.preparation}`);
  let text = parts.join(" ").replace(" ,", ",");
  if (item.note) text += ` (${item.note})`;
  if (item.alternative) {
    const alt = item.alternative;
    const altParts = [altAmount !== null ? formatAmount(altAmount, alt.unit) : null, alt.unit, alt.name]
      .filter(Boolean)
      .join(" ");
    text += ` (or ${altParts}${alt.note ? ` ${alt.note}` : ""})`;
  }
  return text;
}

const FRACTIONS: [number, string][] = [
  [0, ""],
  [1 / 8, "1/8"],
  [1 / 4, "1/4"],
  [1 / 3, "1/3"],
  [3 / 8, "3/8"],
  [1 / 2, "1/2"],
  [5 / 8, "5/8"],
  [2 / 3, "2/3"],
  [3 / 4, "3/4"],
  [7 / 8, "7/8"],
  [1, ""],
];

/** Kitchen-friendly numbers: whole grams and millilitres, otherwise common fractions. */
export function formatAmount(n: number, unit: string | null): string {
  if (unit && METRIC_UNITS.has(unit)) {
    return n >= 10 ? String(Math.round(n)) : String(Math.round(n * 10) / 10);
  }
  let whole = Math.floor(n);
  const frac = n - whole;
  const [value, label] = FRACTIONS.reduce((best, f) => (Math.abs(f[0] - frac) < Math.abs(best[0] - frac) ? f : best));
  if (Math.abs(value - frac) > 0.04) return String(Math.round(n * 100) / 100);
  if (value === 1) whole += 1;
  if (whole === 0) return label || "0";
  return label ? `${whole} ${label}` : String(whole);
}
