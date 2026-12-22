# Launch plan: 10,000 users in 4 weeks, one engineer

**The bet:** what makes this product worth using is that it's trustworthy. It reads a messy recipe correctly, says so when it isn't sure, and never quietly invents an amount. So I ship the smallest product that does that end to end, and spend the rest of the time on the things that break at 10,000 users: cost, rate limits, and the errors the checker can't see.

## What I ship first

**Week 1: make what exists production-shaped**
- Deploy the current app (one Node service on Fly or Render, plus managed Postgres). Logs go to a table instead of a file, so I can query them.
- Sign-in with an email magic link, only so recipes can be saved and per-user quotas can work. No passwords, no profiles.
- Guardrails before any traffic: the Console spend limit, per-user and per-IP rate limits, the daily budget cap (already built), Sentry, and an uptime check.
- **Ask Anthropic for a rate-limit tier increase on day 1.** At launch, concurrency is the real risk, not the average load.
- Build the golden set: 40 real messy recipes (forums, recipe cards, my family's texts) with hand-written answers, run by `npm run eval` in CI on every change.

**Week 2: the user is the reviewer**
- At launch, "needs a look" items are shown to the user inline ("We weren't sure about this one"), with the quoted text and a one-tap edit. No internal review queue to staff.
- Every user edit is logged as a correction. That's the signal for the checker's blind spots.
- Save recipes, scale them, and copy a clean shopping list.
- Private beta with ~100 people. Watch every needs-a-look item and every edit by hand.

**Week 3: open the beta to ~1,000 and cut cost**
- Fix the top 3 failure types from the logs: new checker rules, prompt changes, or answer-key additions. The golden set grows every week.
- A recipe-hash cache, so repeat pastes are free.
- Decide on the model with data: run the golden set on Haiku 5.5 and Opus 5.5, and if Haiku holds the score, use it first and escalate to Opus only on checker failure.
- Load test at 5× the expected peak, with the AI mocked and then with it live.

**Week 4: launch to 10,000**
- Runbook: what to do if Claude is slow or down (a clear message, queue and retry, no silent failures), if spend spikes (the cap trips; raise it or not), or if quality drops (roll back the prompt version).
- A kill switch per feature and a version tag on the prompt in every log line.
- Staged rollout: 2k, then 5k, then 10k over 3–4 days, holding at each step for a day of clean metrics.

## What I cut

URL import and scraping, photo/OCR input, nutrition, unit conversion, meal plans, merging shopping lists across recipes, native apps, sharing, other languages, a staffed review tool, and fine-tuning. Each is a good v2 idea, and each would take a week I don't have. Import and photos are the first to add back, because they're the most likely to be requested.

## How I know it's working

| Metric | Target at launch | Why |
|---|---|---|
| Golden-set score (`npm run eval`) | ≥ 95%, never drops on a release | Quality gate; CI blocks a regression |
| Ingredients passing the checker first try | ≥ 90% | AI quality in production |
| Ingredients on needs-a-look | ≤ 3% | User friction, and what to fix next |
| User edits to *accepted* items | ≤ 2% | **Errors the checker missed.** The most important number. |
| Cost per recipe, p50 / p95 | ≤ $0.03 / $0.08 | Spend; a p95 spike means retries are spiking |
| Latency, p95 | ≤ 8 s | People leave if it's slow |
| 5xx / AI call failure rate | ≤ 0.5% | Reliability |
| Activation: signed-up users who read ≥ 1 recipe | ≥ 60% | Whether the product lands |
| Week-2 retention | Track it, no target yet | Whether it's worth more than one use |

All of it comes from the call log plus product events, in one dashboard. Alerts go to my phone for spend at 80% of the daily cap, error rate, and p95 latency.

## How I update you each week

A short written update every Friday, same format every week, readable in two minutes:

1. **Shipped:** what's live, with links.
2. **Numbers:** the table above, with this week vs. last week.
3. **What broke:** incidents and the worst failures, with a fix or a plan.
4. **Next week:** the top 3, in order.
5. **Need from you:** decisions or unblocks, each with my recommendation.
6. **Risk to the date:** green, yellow or red, and why.

If something goes red mid-week, you hear about it that day, not on Friday.
