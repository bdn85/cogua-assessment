# Recipe reader that checks its own work

Paste a messy recipe, get clean ingredient data back. Claude reads each ingredient (name, amount, unit, alternative, and the exact text it came from). A rule-based checker then verifies every item against the recipe. Failures go back to Claude with the exact error, up to 2 retries. Anything still wrong lands on a **needs a look** list. Every call is logged with what failed, what was tried and what it cost.

```
recipe ─▶ Claude: extract ─▶ checker ─┬─ pass ─────────────────────────────▶ ingredients
                                      └─ fail ─▶ Claude: repair (errors) ─▶ checker ─┬─ pass ─▶ ingredients
                                                  ▲  only the failed items           ├─ fail ─▶ (retry, max 2)
                                                  └──────────────────────────────────┘
                                                                after 2 retries ─▶ needs a look
```

## Run it

Needs Node 20.12+.

```bash
npm install
cp .env.example .env              # add ANTHROPIC_API_KEY for live runs (loaded automatically; a shell export also works)

npm start                         # web page on http://localhost:3000
npm run eval                      # all 3 recipes vs hand-written answers (the one command)
npm test                          # 52 unit tests: checker rules, parsing, scaling, retry loop
npm run parse -- recipe.txt --serves 4   # CLI: read one recipe and scale it
```

**No API key?** Everything still runs. `npm run eval` and the web page replay saved responses for the three sample recipes. `eval/replays/recorded/` holds real Claude Opus 5.5 responses from a live run (`--record`). `eval/replays/scripted/` holds **hand-written** responses that deliberately make mistakes, so the retry, withdraw and needs-a-look paths can be seen without a key. They are labelled as scripted in every output.

**Behind a proxy?** If `HTTPS_PROXY` / `HTTP_PROXY` is set, API calls go through it (`NO_PROXY` is honoured). Node's built-in `fetch` ignores these variables, so the app routes the SDK through undici's `EnvHttpProxyAgent`. A `403 Request not allowed` from the API usually means the request left from a region Anthropic doesn't serve, which a proxy fixes.

| Command | What it does |
|---|---|
| `npm run eval` | Live if a key is set, otherwise replay |
| `npm run eval -- --live` / `--replay` | Force live, or replay the recorded real responses |
| `npm run eval -- --scripted` | Replay the hand-scripted responses (failure paths) |
| `npm run eval -- --record` | Live, and save responses to `eval/replays/recorded/` |
| `npm run eval -- --inject-fault` | Corrupt the first AI answer (a wrong amount, a fake unit, a paraphrased quote) to show the checker and retry working |
| `npm run eval -- --only pasta` | One recipe |
| `npm run check` | Type-check + tests + both replay evals (what CI runs; no key needed) |

Environment: `RECIPE_MODEL` (default `claude-opus-5-5`), `RECIPE_EFFORT` (default `low`), `RECIPE_MAX_OUTPUT_TOKENS` (8192), `MAX_COST_PER_RECIPE_USD` (0.25), `DAILY_BUDGET_USD` (20), `PORT`.

## The checker

Plain TypeScript, no AI ([src/checker.ts](src/checker.ts)). The same input always gets the same verdict, and every failure is a sentence that can go straight back to the model.

| Rule | Catches |
|---|---|
| Shape | Re-validates the model's JSON with the same Zod schema sent to the API. |
| Quote is in the recipe | `source_text` must appear word-for-word (whitespace-insensitive, case-sensitive) and can't start or end mid-token. "2 tsp jarred" is *not* a quote of "1 1/2 tsp jarred". |
| Not removed | Fails an item whose sentence says it was taken out ("the original had heavy cream but i cut it"). |
| Name is in the quote | The name must be written in the quoted text. |
| Amount is a number | Must be positive and finite. |
| Amount is the one written | The number must be one written in the quote. Handles `1 1/2`, `1/4`, `½`, `0.5`, `200g`, "half", "dozen". "pinch of salt" can be an implied 1, but only with a real unit, so "lots" can't become "1 lots". A null amount fails if the quote states one. |
| Unit is real | Must be on a known list ([src/units.ts](src/units.ts)), then normalised (`lbs` → `lb`). `hr`, `lots` and `some` fail. Null means a count of whole things (2 eggs). |
| Unit is the one written | A real unit that isn't in the quote fails (`kg` for "2 lbs"). |
| Alternative | Gets its own quote and amount checks ("2 if you like it hot", "or 1 1/2 tsp jarred"). |
| Servings | Must be quoted, and the numbers must be written. |

Errors block an item. Warnings, such as "no amount given, not scaled" for "salt to taste", are shown but don't block.

**Retries.** Only the failed items go back to the model, each with its own error messages, so the model's output on a retry is small. The model either sends a corrected item or withdraws it ("Simmer 1 hr" is a step, not an ingredient). After the first try plus 2 retries, the item goes to **needs a look**, with every attempt and its errors. If an entire call fails (refusal, cut off at max_tokens, unparseable), it counts as a try. If the stated servings fail the checker, they're dropped and the user is asked, with no extra AI call, because servings drive every scaled amount.

**Logs.** `logs/runs.jsonl` has one JSON line per model call: kind, attempt, the errors sent back, tokens in/out, cost in USD, latency and stop reason. There is also one `check` line per round (which ids passed or failed, and why) and a `recipe_done` summary. Load it with `jq`, a spreadsheet or DuckDB.

## Scaling servings

The base number only comes from the recipe when the recipe states a single number ("Makes about 12 pancakes" → 12). With no servings (the pasta), the app asks. With a range ("Serves 6-8"), the app also asks, offering 6, 7 and 8, because picking 7 would be a guess. Amounts and alternatives are multiplied. Items with no amount (salt to taste, parmesan "lots") are left as written. Package sizes stay fixed (you buy 2 cans, not a 30 oz can). Output uses whole grams/ml and common kitchen fractions.

## The eval

`npm run eval` runs all three recipes through the full pipeline and grades them against answers I wrote by hand ([eval/answers/](eval/answers/)). Each ingredient is scored on 5 points: found, amount, unit, alternative, and quote. The answer files list accepted alternative readings where a careful person would also be right: "about half a box of spaghetti (8oz)" is 8 oz with 0.5 box as the alternative, or the other way round. Each recipe also gets three recipe-level checks: nothing invented (no heavy cream, no "Simmer"), servings correct, and scaling asks when it should. The output shows ✓/✗ per field, what the checker did on its own, the needs-a-look list, and cost.

**Live results (Claude Opus 5.5, low effort):**

| Run | Ingredients correct | Recipe checks | Field score | Calls | Cost |
|---|---|---|---|---|---|
| `npm run eval` | 17/17 | 9/9 | 85/85 | 3 (no retries needed) | $0.064 total |
| `npm run eval -- --inject-fault` (8 faults injected) | 17/17 | 9/9 | 85/85 | 6 (all 8 faults caught, all fixed on retry 1) | $0.120 total |

The scripted replay (`--scripted`) scores 16/17 on purpose, with parmesan on needs-a-look, to show the give-up path.

A live fault-injection run also found a real checker bug: amounts were compared with a 1% relative tolerance, so 201 passed for "200g". The tolerance is now absolute, with a regression test.

The things the answer key treats as traps: `Simmer 1 hr` (a step), `Serves 6-8` (a range: ask), `(NOT soda)` (a note, not an alternative), `pinch` (a real unit with an implied 1), `zest of 1 lemon plus the juice` (one lemon), `parmesan?? lots` (no amount), `heavy cream but i cut it` (must not appear), and no servings stated in the pasta recipe (must ask).

## Cost per recipe

Default model is Claude Opus 5.5 at low effort ($4 / $20 per million input / output tokens; thinking tokens are billed as output).

Measured on the three recipes (from `logs/runs.jsonl`):

| | Input tokens | Output tokens | Cost | Time |
|---|---|---|---|---|
| Recipe, right first time (1 call) | 3,020–3,054 | 429–511 | **$0.021–0.022** | 7.5–10 s |
| Recipe with one repair round (2 calls) | 6,245–6,512 | 603–781 | **$0.037–0.041** | 10–14 s |
| Hard ceiling | | | $0.25 per recipe (configurable) | |

About 85% of the input is the fixed part: instructions plus the output schema, which the API adds to the prompt. So cost barely depends on recipe length, and a repair round costs roughly as much as the first call. Prompt caching would cut that fixed part to a tenth of the price once it clears the cache minimum. On Claude Haiku 5.5 ($0.10 / $0.50) the same recipe would cost about $0.0005, 40x less. That's a one-line switch (`RECIPE_MODEL=claude-haiku-5-5`), and the eval is how to decide whether the quality holds.

## How I'd cap AI spend

Already in the code:

1. **Bounded calls per recipe.** One extraction plus at most 2 repairs, and repairs only resend the failed items.
2. **Bounded tokens per call.** `max_tokens` 8192 and low effort. The worst case for one call is about $0.16.
3. **Per-recipe spend cap.** `MAX_COST_PER_RECIPE_USD`, default $0.25. Once spent, retries stop and the remaining items go to needs a look, labelled with the reason.
4. **Daily spend cap.** `DAILY_BUDGET_USD`. The server refuses new recipes with a 429 once today's spend hits the limit.
5. **Input limit.** Recipes over 8,000 characters are refused before any call is made.

What I'd add for launch, in this order:

6. **A spend limit on the Anthropic Console workspace.** A hard backstop outside our code that holds even if the app has a bug.
7. **Per-user quotas** (for example 30 recipes/day) and per-IP rate limits, so one user or script can't drain the daily budget.
8. **A cache keyed by a hash of the normalised recipe text.** The same recipe pasted twice costs nothing the second time. Popular recipes get pasted a lot.
9. **A cheap model first, escalating only on checker failure.** Haiku does the extraction, and only items that still fail after a Haiku retry go to Opus. The checker makes this safe, because a bad cheap answer gets caught, not shipped. I'd switch only once the eval says Haiku holds the score.
10. **Alerts** at 50% and 80% of the daily budget, and on cost per recipe p95 drifting up (a sign that retries are spiking).

At 10,000 users × ~5 recipes a month, that's ~50k recipes: about $1,100–1,300 a month on Opus 5.5 at the measured rates, or tens of dollars on Haiku, before caching.

## Design choices

- **Structured outputs and the checker do different jobs.** The API's JSON schema guarantees the *shape* (an amount is always a number or null). The checker guarantees the *meaning* (it's the number the recipe wrote). The shape guarantee means retries are spent on real mistakes, not broken JSON.
- **Quote-grounding is the core trick.** Every field has to be traceable to a verbatim span, and the amount and unit have to be *in* that span. That turns "did the AI make this up?" into a string search.
- **The checker has limits, and the eval covers them.** A rule can't know that "1 can" should be 15 oz or that "lemon" is better than "lemon zest". Those are judgement calls, and the hand-written answer key is where they're scored.
- **Refusal fallbacks.** Requests opt into server-side fallbacks (`fallbacks: "default"`), so a rare safety decline re-runs on a suitable model inside the same call. If the whole chain declines, the pipeline treats it as a failed try.
- **No framework.** `node:http` and one HTML file. There's nothing to configure, and the interesting code is the pipeline.

## Layout

```
src/
  schema.ts     Zod schema: sent to the API as the output format, re-checked locally
  checker.ts    the rules
  units.ts      known units and their spellings
  quantity.ts   reads 1 1/2, 1/4, ½, "half" out of text
  prompts.ts    extraction and repair prompts
  model.ts      Claude call (structured output, effort, fallbacks)
  pipeline.ts   extract → check → repair loop, spend cap, logging, needs-a-look
  scale.ts      servings: ask-don't-guess, scaling, kitchen fractions
  replay.ts     record and replay model responses
  fault.ts      fault injection for demos
  budget.ts     daily spend cap
  env.ts        loads .env
  server.ts     web server; public/index.html is the page
  cli.ts        command-line reader
eval/
  recipes.ts    the 3 recipes, verbatim
  answers/      hand-written expected answers
  replays/      recorded/ = real responses from a live run; scripted/ = hand-written failure cases
  grade.ts      scoring
  run.ts        npm run eval
test/           vitest unit tests
docs/
  LAUNCH_PLAN.md   10,000 users in 4 weeks
```

## AI tools used

- **Claude Code (Claude Opus 5.5)** wrote most of the code, tests and docs in this repo.
- **Claude API (Claude Opus 5.5)** is the model the app calls at runtime.
- No other AI tools.
