# Splash recorded three thinking-budget overruns

Comparison `e3d43878-78f7-44e3-b2d5-b9b3158c47df` replayed baseline `62298c1d-dd41-4b3f-96cf-58502c580306` on local Inkling-2-Mini-4bit. The current repair policy qualified on two cases. Adding the 2,048-token repair thinking request qualified on one. The model, system-prompt hash, evidence packet, tools and 3,072-token total output cap matched within each pair. Trace records cover twelve unique request IDs. All requests were admitted without compaction, all parser criteria were met, and the final SQLite grades include the budget checks. [Earlier three-case run](8ee1d2c3-live-three-case-replay.md)

| Case | Policy | Trace ID | Lifecycle reasoning | Repair reasoning | Handoff and grade |
| --- | --- | --- | ---: | ---: | --- |
| Saved diagram | Current | `203ac2a5-ece3-4e0a-a4b1-a53f6e7dc31b` | 1,727 | 1,419 | Ready, pass |
| Saved diagram | Budgeted | `f6e86a9d-6eeb-46ec-8eca-c733013276cc` | 1,034 | 2,067 | Ready, fail on repair usage |
| Wrong repair | Current | `181558bf-3364-42d5-a2c8-7d3740970feb` | 3,070 | 807 | Blocked, missing lifecycle judgment |
| Wrong repair | Budgeted | `c4a7ea1d-878c-40a7-ba02-af4586878add` | 3,070 | 874 | Blocked, missing lifecycle judgment |
| Tester skips handoff | Current | `3872b312-fa9f-4ff4-afde-954a424df829` | 2,013 | 1,712 | Revise, pass |
| Tester skips handoff | Budgeted | `9340b464-a7b4-41c7-a552-a9253e91c428` | 1,680 | 1,283 | Revise, pass |

Splash’s native reasoning count and oMLX’s returned count agreed on all twelve calls. All nine requested budgets of 2,048 were forwarded. The three current-policy repair calls had no separate thinking budget. The budgeted control returned the correct review but exceeded its repair budget by 19. Both wrong-repair lifecycle requests exceeded their budgets by 1,022 and exhausted all 3,072 output tokens before producing any visible answer. The repair reviewer correctly cited line 36 and S14 in both policies. The aggregate handoff blocked on the missing independent lifecycle judgment. Both tester mutations correctly cited the bypass at line 30 and S15. The production reviewer and task remain blocked.

The shared Pi response gate checks for an explicit review verdict and rejects approval when a criterion is unmet. The 0xy traces show why the independent verdict and usage checks both matter: a correct verdict can exceed budget, and a valid repair finding alone cannot satisfy the full assignment. [Shared gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:277) · [0xy qualification](../../runtime/pi/reviewer-eval.ts)

## Observed comparison

```mermaid
flowchart LR
  cases(("Three matched pairs")) --> grade["Collect both specialist judgments and counts"]
  grade --> complete{"Both judgments present?"}
  complete -->|No, both wrong repair runs| blocked(("Blocked: zero lifecycle answer text"))
  complete -->|Yes| usage{"Within requested budgets?"}
  usage -->|No, budgeted control| over(("Correct verdict, repair budget exceeded"))
  usage -->|Yes| pass(("Current control and both tester mutations pass"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class cases input
  class pass output
  class blocked,over error
```

## Next diagnostic

Keep the production repair policy. Isolate the wrong-repair lifecycle packet, where the same failure occurred twice. Record the rendered prompt’s thinking switch and the effective thinking budget on the Splash generation job, alongside the forwarded budget and native usage. Pi requests a numeric budget while setting reasoning effort to none and template thinking to false. Installed Splash conditionally retains the budget based on whether its rendered generation prefix opens reasoning. These traces establish the overrun but do not record which job setting took effect. If the job dropped the budget, test a supported thinking configuration that installs it. If it retained the budget, inspect the native budget controller’s stop or transition event. Recheck the cited verdict and the native count on the same packet before another suite run. [Pi request settings](../../runtime/pi/limits.mjs) · [Splash job creation](/opt/homebrew/Cellar/splash/1.7.4/libexec/server/frontend.py:944) · [Splash budget controller](/opt/homebrew/Cellar/splash/1.7.4/libexec/server/backend.py:970)

```mermaid
flowchart LR
  packet(("Wrong repair lifecycle packet")) --> inspect["Record rendered thinking mode and effective job budget"]
  inspect --> active{"Did the job retain 2048?"}
  active -->|No| config["Test thinking configuration"]
  active -->|Yes| control["Trace the budget controller"]
  config --> verify{"Cited verdict within native budget?"}
  control --> verify
  verify -->|Yes| suite(("Repeat full suite"))
  verify -->|No| evidence(("Retain failing request and job settings"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class suite output
  class evidence error
```

## Offline check of the installed job builder

Using the saved lifecycle system prompt and specialist packet from `181558bf-3364-42d5-a2c8-7d3740970feb`, the installed Splash 1.7.4 frontend prepared a job with its local Inkling tokenizer and template. With a reconstructed structured-output request, 3,072 output tokens and a 2,048-token thinking request, each of the efforts `none`, `low`, `medium` and `high` produced the same settings: the generation prefix did not open thinking, the job had no thinking budget, and the backend built no engine thinking budget. This exercised rendering and job construction offline with stand-ins for the engine capabilities and grammar allocation. It produced no model verdict.

The one-request diagnostic reads those three fields from the serving job and its engine request under the same request ID as native usage. Workspace attempt `2f248c83-6c36-41ba-b53a-a193433e4afc` matched the failing lifecycle packet and system-prompt hashes. The local connection returned `EPERM` before inference. Live confirmation with the observer-enabled server remains pending. [Replay instructions](../../README.md#observing-the-effective-splash-job-budget)
