import { randomUUID } from "node:crypto";
import { checkIngredient, checkServings, type Issue } from "./checker.js";
import { costUsd, type Usage } from "./cost.js";
import type { RunLogger } from "./log.js";
import type { ModelCall, RecipeModel } from "./model.js";
import type { FailedItem } from "./prompts.js";
import type { Ingredient, Servings } from "./schema.js";

export interface PipelineOptions {
  /** Repair rounds after the first extraction. The brief says 2. */
  maxRetries?: number;
  /** Hard stop on spend for one recipe; remaining failures go to "needs a look". */
  maxCostUsd?: number;
  /** Refuse inputs bigger than this before spending anything. */
  maxRecipeChars?: number;
  logger?: RunLogger;
  /** Free-form tag carried into every log line (e.g. the eval recipe id). */
  tag?: string;
}

export const DEFAULTS = { maxRetries: 2, maxCostUsd: 0.25, maxRecipeChars: 8000 } as const;

export interface Attempt {
  attempt: number; // 0 = first extraction, 1..n = repair rounds
  ingredient: unknown;
  errors: Issue[];
}

export interface AcceptedIngredient extends Ingredient {
  id: number;
  /** 0 if right first time, otherwise the repair round that fixed it. */
  fixedOnAttempt: number;
  warnings: string[];
}

export interface ReviewItem {
  id: number;
  reason: string;
  lastErrors: Issue[];
  history: Attempt[];
}

export interface CallRecord {
  kind: "extract" | "repair";
  attempt: number;
  model: string;
  usage: Usage;
  costUsd: number;
  latencyMs: number;
  failure?: string;
}

export interface RecipeResult {
  runId: string;
  model: string;
  title: string | null;
  ingredients: AcceptedIngredient[];
  needsReview: ReviewItem[];
  /** Items the model withdrew on repair because they weren't ingredients (e.g. a cooking step). */
  removed: { id: number; ingredient: unknown; errors: Issue[] }[];
  servings: Servings | null;
  /** Set when the recipe stated servings but the checker couldn't verify them. */
  servingsIssue: string | null;
  calls: CallRecord[];
  totals: { calls: number; inputTokens: number; outputTokens: number; costUsd: number; latencyMs: number };
}

interface Pending {
  id: number;
  current: unknown;
  errors: Issue[];
  history: Attempt[];
}

export async function processRecipe(
  recipe: string,
  model: RecipeModel,
  options: PipelineOptions = {},
): Promise<RecipeResult> {
  const opts = { ...DEFAULTS, ...options };
  const runId = randomUUID();
  const log = (event: Record<string, unknown>) => opts.logger?.write({ runId, tag: opts.tag, ...event });

  const result: RecipeResult = {
    runId,
    model: model.label,
    title: null,
    ingredients: [],
    needsReview: [],
    removed: [],
    servings: null,
    servingsIssue: null,
    calls: [],
    totals: { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: 0 },
  };

  if (recipe.trim() === "") throw new Error("Recipe is empty.");
  if (recipe.length > opts.maxRecipeChars) {
    throw new Error(`Recipe is ${recipe.length} characters; the limit is ${opts.maxRecipeChars}.`);
  }

  const record = <T>(kind: CallRecord["kind"], attempt: number, call: ModelCall<T>, extra: Record<string, unknown>) => {
    const cost = costUsd(call.model, call.usage);
    const rec: CallRecord = {
      kind,
      attempt,
      model: call.model,
      usage: call.usage,
      costUsd: cost,
      latencyMs: call.latencyMs,
      ...(call.failure ? { failure: call.failure } : {}),
    };
    result.calls.push(rec);
    result.totals.calls += 1;
    result.totals.inputTokens += call.usage.input_tokens;
    result.totals.outputTokens += call.usage.output_tokens;
    result.totals.costUsd += cost;
    result.totals.latencyMs += call.latencyMs;
    log({
      event: "model_call",
      kind,
      attempt,
      model: call.model,
      input_tokens: call.usage.input_tokens,
      output_tokens: call.usage.output_tokens,
      cost_usd: cost,
      latency_ms: call.latencyMs,
      stop_reason: call.stopReason,
      failure: call.failure ?? null,
      ...extra,
    });
  };

  // --- Attempt 0: extract everything --------------------------------------
  let extraction = await model.extract(recipe);
  record("extract", 0, extraction, {});
  // A whole-call failure (refusal, truncation) is retried as a fresh extraction.
  let extractTries = 0;
  while (!extraction.data && extractTries < opts.maxRetries && result.totals.costUsd < opts.maxCostUsd) {
    extractTries += 1;
    extraction = await model.extract(recipe);
    record("extract", extractTries, extraction, {});
  }
  if (!extraction.data) {
    result.needsReview.push({
      id: -1,
      reason: `the model returned nothing usable: ${extraction.failure ?? "unknown"}`,
      lastErrors: [],
      history: [],
    });
    log({ event: "recipe_done", status: "extraction_failed", ...summary(result) });
    return result;
  }

  result.title = extraction.data.title;
  let pending: Pending[] = [];

  extraction.data.ingredients.forEach((raw, id) => {
    const check = checkIngredient(raw, recipe);
    const history: Attempt[] = [{ attempt: 0, ingredient: raw, errors: check.errors }];
    if (check.ok) {
      result.ingredients.push({ ...check.normalized, id, fixedOnAttempt: 0, warnings: check.warnings });
    } else {
      pending.push({ id, current: raw, errors: check.errors, history });
    }
  });
  log({ event: "check", attempt: 0, passed: result.ingredients.map((i) => i.id), failed: failuresForLog(pending) });

  // --- Attempts 1..maxRetries: send only the failures back with the errors --
  for (let attempt = 1; attempt <= opts.maxRetries && pending.length > 0; attempt++) {
    if (result.totals.costUsd >= opts.maxCostUsd) {
      log({ event: "budget_stop", attempt, spent_usd: result.totals.costUsd, limit_usd: opts.maxCostUsd });
      break;
    }

    const failed: FailedItem[] = pending.map((p) => ({ id: p.id, ingredient: p.current, errors: p.errors }));
    const repair = await model.repair(recipe, failed);
    record("repair", attempt, repair, { sent: failuresForLog(pending) });

    if (!repair.data) continue; // Counts as a used try; items stay pending.

    const fixes = new Map(repair.data.fixes.map((f) => [f.id, f]));
    const stillPending: Pending[] = [];
    for (const p of pending) {
      const fix = fixes.get(p.id);
      if (!fix) {
        const errors = [...p.errors];
        p.history.push({ attempt, ingredient: null, errors: [{ rule: "schema", message: "model returned no fix for this id" }] });
        stillPending.push({ ...p, errors });
        continue;
      }
      if (fix.action === "remove") {
        result.removed.push({ id: p.id, ingredient: p.current, errors: p.errors });
        continue;
      }
      const check = checkIngredient(fix.ingredient, recipe);
      p.history.push({ attempt, ingredient: fix.ingredient, errors: check.errors });
      if (check.ok) {
        result.ingredients.push({ ...check.normalized, id: p.id, fixedOnAttempt: attempt, warnings: check.warnings });
      } else {
        stillPending.push({ ...p, current: fix.ingredient, errors: check.errors });
      }
    }
    pending = stillPending;
    log({
      event: "check",
      attempt,
      passed: result.ingredients.filter((i) => i.fixedOnAttempt === attempt).map((i) => i.id),
      removed: result.removed.map((r) => r.id),
      failed: failuresForLog(pending),
    });
  }

  // --- Whatever is left needs a human -------------------------------------
  const outOfBudget = result.totals.costUsd >= opts.maxCostUsd;
  for (const p of pending) {
    result.needsReview.push({
      id: p.id,
      reason: outOfBudget
        ? `stopped: recipe hit the $${opts.maxCostUsd} spend cap`
        : `still failing after ${opts.maxRetries} retries`,
      lastErrors: p.errors,
      history: p.history,
    });
  }
  result.ingredients.sort((a, b) => a.id - b.id);

  // --- Servings: verify, never guess --------------------------------------
  // If the stated servings don't check out we drop them and ask the user,
  // rather than spend another call: servings drive every scaled amount.
  const servings = extraction.data.servings;
  if (servings) {
    const check = checkServings(servings, recipe);
    if (check.ok) result.servings = servings;
    else result.servingsIssue = check.errors.map((e) => e.message).join("; ");
  }

  log({ event: "recipe_done", status: result.needsReview.length ? "needs_review" : "ok", ...summary(result) });
  return result;
}

function failuresForLog(pending: Pending[]) {
  return pending.map((p) => ({ id: p.id, errors: p.errors.map((e) => `${e.rule}: ${e.message}`) }));
}

function summary(r: RecipeResult) {
  return {
    title: r.title,
    accepted: r.ingredients.length,
    fixed_by_retry: r.ingredients.filter((i) => i.fixedOnAttempt > 0).length,
    needs_review: r.needsReview.length,
    removed: r.removed.length,
    servings_issue: r.servingsIssue,
    calls: r.totals.calls,
    input_tokens: r.totals.inputTokens,
    output_tokens: r.totals.outputTokens,
    cost_usd: r.totals.costUsd,
    latency_ms: r.totals.latencyMs,
  };
}
