/**
 * npm run parse -- recipe.txt                 read one recipe (or pipe it on stdin)
 * npm run parse -- recipe.txt --serves 4      scale to 4 (asks for the base if the recipe doesn't say)
 * npm run parse -- recipe.txt --base 6        tell it the recipe's base servings
 * npm run parse -- recipe.txt --inject-fault  demo the checker
 * npm run parse -- recipe.txt --json          print the full result as JSON
 */
import "./env.js";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { ClaudeModel, type RecipeModel } from "./model.js";
import { FaultInjectingModel } from "./fault.js";
import { processRecipe } from "./pipeline.js";
import { formatAmount, resolveBase, scaleIngredients } from "./scale.js";
import { JsonlLogger, DEFAULT_LOG_PATH } from "./log.js";
import { formatUsd } from "./cost.js";

const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const flag = (name: string) => args.includes(`--${name}`);
const file = args.find((a, i) => !a.startsWith("--") && !["--serves", "--base"].includes(args[i - 1] ?? ""));

async function readInput(): Promise<string> {
  if (file) return readFileSync(file, "utf8");
  if (process.stdin.isTTY) throw new Error("Pass a recipe file, or pipe a recipe on stdin.");
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

async function ask(question: string): Promise<number> {
  if (!process.stdin.isTTY || !file) throw new Error(`${question} Pass it with --base N.`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const n = Number(await rl.question(`${question} `));
      if (n > 0) return n;
      console.log("Please enter a positive number.");
    }
  } finally {
    rl.close();
  }
}

async function main() {
  const recipe = await readInput();
  let model: RecipeModel = new ClaudeModel();
  if (flag("inject-fault")) model = new FaultInjectingModel(model);

  const result = await processRecipe(recipe, model, { logger: new JsonlLogger(DEFAULT_LOG_PATH), tag: "cli" });
  if (flag("json")) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`\n${result.title ?? "Recipe"}`);
  for (const i of result.ingredients) {
    const tag = i.fixedOnAttempt ? `  [fixed on retry ${i.fixedOnAttempt}]` : "";
    const amount = i.amount === null ? null : formatAmount(i.amount, i.unit);
    console.log(`  - ${[amount, i.unit, i.name].filter((x) => x !== null).join(" ")}${tag}   <- "${i.source_text}"`);
  }
  for (const n of result.needsReview) {
    console.log(`  ? NEEDS A LOOK #${n.id}: ${n.reason}: ${n.lastErrors.map((e) => e.message).join("; ")}`);
  }
  console.log(`  ${result.totals.calls} call(s), ${formatUsd(result.totals.costUsd)}`);

  const serves = opt("serves");
  if (!serves) return;
  const userBase = opt("base") ? Number(opt("base")) : undefined;
  let base = resolveBase(result.servings, userBase);
  if (base.status === "ask") base = resolveBase(result.servings, await ask(base.question));
  if (base.status !== "ok") return;

  console.log(`\nScaled from ${base.base} to ${serves} ${base.unit}:`);
  for (const i of scaleIngredients(result.ingredients, base.base, Number(serves))) console.log(`  - ${i.display}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
