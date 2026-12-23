import { hasAnthropicCredential } from "./env.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ClaudeModel, type RecipeModel } from "./model.js";
import { ReplayModel } from "./replay.js";
import { FaultInjectingModel } from "./fault.js";
import { processRecipe, DEFAULTS, type AcceptedIngredient } from "./pipeline.js";
import { resolveBase, scaleIngredients } from "./scale.js";
import { JsonlLogger, DEFAULT_LOG_PATH } from "./log.js";
import { DailyBudget } from "./budget.js";
import { normalizeSpace } from "./checker.js";
import type { Servings } from "./schema.js";
import { RECIPES } from "../eval/recipes.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 3000);
const hasCredential = hasAnthropicCredential();
const maxCostUsd = Number(process.env.MAX_COST_PER_RECIPE_USD ?? DEFAULTS.maxCostUsd);
const budget = new DailyBudget(Number(process.env.DAILY_BUDGET_USD ?? 20));
const logger = new JsonlLogger(DEFAULT_LOG_PATH);
const page = () => readFileSync(join(root, "public", "index.html"));

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Without a key the page still works for the three sample recipes by
 * replaying eval/replays/. Anything else needs a live model.
 */
function pickModel(recipe: string, injectFault: boolean): RecipeModel {
  let model: RecipeModel;
  if (hasCredential) {
    model = new ClaudeModel();
  } else {
    const sample = RECIPES.find((r) => normalizeSpace(r.text) === normalizeSpace(recipe));
    if (!sample) {
      throw new HttpError(
        503,
        "No ANTHROPIC_API_KEY is set, so only the three sample recipes work (they replay saved responses). Set a key to read any recipe.",
      );
    }
    const recorded = join(root, "eval", "replays", "recorded", `${sample.id}.json`);
    const scripted = join(root, "eval", "replays", "scripted", `${sample.id}.json`);
    model = ReplayModel.fromFile(existsSync(recorded) ? recorded : scripted);
  }
  return injectFault ? new FaultInjectingModel(model) : model;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 64_000) throw new HttpError(413, "Request too large.");
  }
  try {
    return JSON.parse(body || "{}");
  } catch {
    throw new HttpError(400, "Body must be JSON.");
  }
}

function send(res: ServerResponse, status: number, data: unknown, type = "application/json") {
  res.writeHead(status, { "content-type": type });
  res.end(type === "application/json" ? JSON.stringify(data) : (data as Buffer));
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (req.method === "GET" && url.pathname === "/") return send(res, 200, page(), "text/html; charset=utf-8");

  if (req.method === "GET" && url.pathname === "/api/status") {
    return send(res, 200, { live: hasCredential, budget: budget.status(), samples: RECIPES });
  }

  if (req.method === "POST" && url.pathname === "/api/parse") {
    const body = await readJson(req);
    const recipe = typeof body.recipe === "string" ? body.recipe : "";
    if (!recipe.trim()) throw new HttpError(400, "Paste a recipe first.");
    if (recipe.length > DEFAULTS.maxRecipeChars) {
      throw new HttpError(413, `Recipes are limited to ${DEFAULTS.maxRecipeChars} characters.`);
    }
    if (!budget.canSpend()) throw new HttpError(429, "Today's AI budget is used up. Try again tomorrow.");

    const model = pickModel(recipe, body.injectFault === true);
    const result = await processRecipe(recipe, model, { logger, maxCostUsd, tag: "web" });
    budget.add(result.totals.costUsd);
    return send(res, 200, { result, base: resolveBase(result.servings) });
  }

  if (req.method === "POST" && url.pathname === "/api/scale") {
    const body = await readJson(req);
    const ingredients = body.ingredients as AcceptedIngredient[];
    const servings = (body.servings ?? null) as Servings | null;
    const userBase = typeof body.base === "number" ? body.base : undefined;
    const target = Number(body.target);
    if (!Array.isArray(ingredients)) throw new HttpError(400, "ingredients must be a list.");

    const base = resolveBase(servings, userBase);
    if (base.status === "ask") return send(res, 200, { base });
    if (!(target > 0)) throw new HttpError(400, "Target servings must be a positive number.");
    return send(res, 200, { base, scaled: scaleIngredients(ingredients, base.base, target) });
  }

  throw new HttpError(404, "Not found.");
}

createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    const status = err instanceof HttpError ? err.status : 500;
    const message = err instanceof Error ? err.message : String(err);
    if (status === 500) console.error(err);
    send(res, status, { error: status === 500 ? `Something went wrong: ${message}` : message });
  });
}).listen(PORT, () => {
  console.log(`Recipe reader on http://localhost:${PORT}`);
  console.log(hasCredential ? `Live mode (${new ClaudeModel().label})` : "Demo mode: no API key, the 3 sample recipes replay saved responses.");
});
