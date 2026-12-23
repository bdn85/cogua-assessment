/**
 * npm run eval                  live if an API credential is set, otherwise replay
 * npm run eval -- --live        force live calls to Claude
 * npm run eval -- --replay      replay recorded real responses (no key, no cost)
 * npm run eval -- --scripted    replay the hand-scripted responses (exercise retry / needs-a-look)
 * npm run eval -- --record      live, and save responses to eval/replays/recorded/
 * npm run eval -- --inject-fault  corrupt the first extraction to show the checker + retry
 * npm run eval -- --only pasta  run a single recipe
 */
import { hasAnthropicCredential } from "../src/env.js";
import { existsSync, readFileSync } from "node:fs";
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

const hasCredential = hasAnthropicCredential();
const live = flag("live") || flag("record") || (!flag("replay") && !flag("scripted") && hasCredential);
if (flag("record") && flag("inject-fault")) {
  console.error("--record and --inject-fault can't be combined: the recording would hold repairs of fake faults.");
  process.exit(1);
}

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = paint(32);
const red = paint(31);
const yellow = paint(33);
const dim = paint(2);
const bold = paint(1);

function modelFor(id: string): RecipeModel {
  const recorded = join(here, "replays", "recorded", `${id}.json`);
  const scripted = join(here, "replays", "scripted", `${id}.json`);
  const replayPath = !flag("scripted") && existsSync(recorded) ? recorded : scripted;
  let model: RecipeModel = live ? new ClaudeModel() : ReplayModel.fromFile(replayPath);
  if (flag("record")) model = new RecordingModel(model, recorded);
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
        flag("scripted")
          ? "SCRIPTED REPLAY: responses come from eval/replays/scripted/, written by hand to exercise the\n" +
              "retry, withdraw and needs-a-look paths. They are not real model output."
          : "REPLAY MODE: no live calls. Responses come from eval/replays/recorded/ (real Claude responses saved\n" +
              "with --record), falling back to the hand-scripted ones. Set ANTHROPIC_API_KEY or pass --live for a live run.",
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
