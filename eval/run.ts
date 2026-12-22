/**
 * npm run eval            live if an API credential is set, otherwise replay
 * npm run eval -- --live  force live calls to Claude
 * npm run eval -- --replay      replay eval/replays/<id>.json (no key, no cost)
 * npm run eval -- --record      live, and save responses to eval/replays/ for later replay
 * npm run eval -- --inject-fault  corrupt the first extraction to show the checker + retry
 * npm run eval -- --only pasta  run a single recipe
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ClaudeModel, type RecipeModel } from "../src/model.js";
import { ReplayModel, RecordingModel } from "../src/replay.js";
import { FaultInjectingModel } from "../src/fault.js";
import { processRecipe, type RecipeResult } from "../src/pipeline.js";
import { JsonlLogger, DEFAULT_LOG_PATH } from "../src/log.js";
import { formatUsd } from "../src/cost.js";
import { RECIPES } from "./recipes.js";
import { grade, type AnswerKey, type RecipeGrade } from "./grade.js";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : undefined;

const hasCredential = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
const live = flag("live") || flag("record") || (!flag("replay") && hasCredential);

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = paint(32);
const red = paint(31);
const yellow = paint(33);
const dim = paint(2);
const bold = paint(1);

function modelFor(id: string): RecipeModel {
  const replayPath = join(here, "replays", `${id}.json`);
  let model: RecipeModel = live ? new ClaudeModel() : ReplayModel.fromFile(replayPath);
  if (flag("record")) model = new RecordingModel(model, replayPath);
  if (flag("inject-fault")) model = new FaultInjectingModel(model);
  return model;
}

function printRecipe(text: string, result: RecipeResult, g: RecipeGrade) {
  console.log(bold(`\n${text.slice(0, 60)}${text.length > 60 ? "..." : ""}`));
  console.log(dim(`  model: ${result.model}`));

  for (const i of g.ingredients) {
    const mark = i.verdict === "correct" ? green("✓") : i.verdict === "needs_review" ? yellow("?") : red("✗");
    const got = i.got ?? "-";
    console.log(`  ${mark} ${i.expected.padEnd(18)} ${got}`);
    for (const p of i.verdict === "correct" ? [] : i.problems) console.log(`      ${dim(p)}`);
  }
  for (const e of g.extras) console.log(`  ${red("+")} ${"(not in key)".padEnd(18)} ${e}`);
  for (const c of g.checks) console.log(`  ${c.pass ? green("✓") : red("✗")} ${c.label.padEnd(18)} ${dim(c.detail)}`);

  // What the automation did on its own, before any grading.
  const firstPassFailures = result.ingredients.filter((i) => i.fixedOnAttempt > 0).length + result.needsReview.length + result.removed.length;
  console.log(
    `  checker: ${firstPassFailures} rejected on first pass, ` +
      `${result.ingredients.filter((i) => i.fixedOnAttempt > 0).length} fixed by retry, ` +
      `${result.removed.length} withdrawn, ${result.needsReview.length} on needs-a-look`,
  );
  for (const r of result.needsReview) {
    console.log(`      ${yellow("needs a look:")} #${r.id} ${r.reason}: ${r.lastErrors.map((e) => e.message).join("; ")}`);
  }
  if (result.servingsIssue) console.log(`      ${yellow("servings unverified:")} ${result.servingsIssue}`);
  console.log(
    dim(
      `  cost ${formatUsd(result.totals.costUsd)} · ${result.totals.calls} call(s) · ` +
        `${result.totals.inputTokens} in / ${result.totals.outputTokens} out tokens · ${result.totals.latencyMs} ms`,
    ),
  );
}

async function main() {
  const logger = new JsonlLogger(DEFAULT_LOG_PATH);
  const recipes = RECIPES.filter((r) => !only || r.id === only);
  if (recipes.length === 0) throw new Error(`No recipe with id "${only}". Try chili, pancakes or pasta.`);

  if (!live) {
    console.log(
      yellow(
        "REPLAY MODE: no API credential found, so model responses come from eval/replays/.\n" +
          "Files marked \"scripted\" were written by hand to exercise the pipeline; they are not real model output.\n" +
          "Set ANTHROPIC_API_KEY (or run with --live) to grade the real model.",
      ),
    );
  }

  let points = 0;
  let maxPoints = 0;
  let cost = 0;
  let checksPassed = 0;
  let checksTotal = 0;
  const verdicts = { correct: 0, wrong: 0, needs_review: 0, missing: 0 };
  let extras = 0;

  for (const recipe of recipes) {
    const key = JSON.parse(readFileSync(join(here, "answers", `${recipe.id}.json`), "utf8")) as AnswerKey;
    const model = modelFor(recipe.id);
    const result = await processRecipe(recipe.text, model, { logger, tag: `eval:${recipe.id}` });
    const g = grade(result, key);
    printRecipe(recipe.text, result, g);

    points += g.points;
    maxPoints += g.maxPoints;
    cost += result.totals.costUsd;
    for (const i of g.ingredients) verdicts[i.verdict] += 1;
    extras += g.extras.length;
    checksPassed += g.checks.filter((c) => c.pass).length;
    checksTotal += g.checks.length;
  }

  const total = verdicts.correct + verdicts.wrong + verdicts.needs_review + verdicts.missing;
  console.log(bold("\nSUMMARY"));
  console.log(`  ingredients fully correct  ${verdicts.correct}/${total}`);
  console.log(`  wrong in some field        ${verdicts.wrong}`);
  console.log(`  sent to needs-a-look       ${verdicts.needs_review}`);
  console.log(`  missed                     ${verdicts.missing}`);
  console.log(`  extra (not in key)         ${extras}`);
  console.log(`  recipe-level checks        ${checksPassed}/${checksTotal}`);
  console.log(`  field score                ${points}/${maxPoints} (${((100 * points) / maxPoints).toFixed(1)}%)`);
  console.log(`  total cost                 ${formatUsd(cost)}${live ? "" : " (replay: recorded usage only)"}`);
  console.log(dim(`  log: ${DEFAULT_LOG_PATH}`));
}

main().catch((err) => {
  console.error(red(String(err instanceof Error ? err.message : err)));
  process.exit(1);
});
