# Splash dropped the lifecycle reviewer's requested thinking budget

On December 10 at 16:02 EST, live eval replay `2115ef41-42a7-476d-a5ff-5986b7f3768e` isolated the lifecycle reviewer on the wrong-repair variant of baseline `62298c1d-dd41-4b3f-96cf-58502c580306`. The reviewer returned the expected lifecycle finding in one turn. The eval failed its configuration check with `generation job has no thinking budget`.

## Observed in the live replay

| Evidence | Recorded value |
| --- | --- |
| Request | `5863f1a8-478d-4b26-b6da-4a929173d895`, Inkling-2-Mini-4bit, 10,612 bytes admitted, zero results shortened |
| Pi and oMLX | Pi requested 2,048 thinking tokens and 3,072 total output tokens. The adapter forwarded 2,048. |
| Splash job and engine request | `renderedThinking=false`, `jobThinkingBudget=null`, `engineThinkingBudget=null` |
| Generation | Splash and oMLX both counted 1,798 reasoning tokens. Total output was 1,932 tokens. The turn stopped normally with 395 characters of answer text. |
| Evidence and verdict | The parser passed. The lifecycle specialist marked the handoff step met, citing diagram line 16 and S15 at `runtime/pi/route.ts` lines 225–228. The repair specialist was outside this replay. |

```mermaid
flowchart LR
  packet(("Saved lifecycle packet")) --> forward["Forward requested budget of 2048"]
  forward --> prepare["Prepare job with rendered thinking false"]
  prepare --> generate["Generate with no engine thinking cap"]
  generate --> verdict(("Cited lifecycle judgment"))
  generate --> gate{"Did the engine receive 2048?"}
  gate -->|No, observed| failed(("Budget check failed"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class verdict output
  class failed error
```

The lifecycle packet and system prompt matched earlier trace `181558bf-3364-42d5-a2c8-7d3740970feb` (SHA-256 prefixes `c0a94fb74e16` and `9cc8e219c257`, respectively). That turn used 3,070 reasoning tokens and returned no answer. Today's run finished below 2,048 with the cap absent. The earlier trace lacks job fields, so only today's run directly establishes the missing controller. The earlier offline replay reproduced the null budget at all four effort settings. The installed Splash frontend attaches the cap only when the rendered generation prefix opens reasoning and the budget is below the total output limit. [Prior comparison and offline replay](203ac2a5-live-repair-budget-comparison.md) · [Frontend job construction](/opt/homebrew/opt/splash/libexec/server/frontend.py:944) · [Engine budget construction](/opt/homebrew/opt/splash/libexec/server/backend.py:962)

The shared Pi extension requires a reviewer verdict and rejects approval with an unmet criterion. That distinction applies here at two levels. The specialist supplied evidence for its assigned criterion. The outer eval also checks whether the requested engine configuration took effect. Both outcomes belong in the review. The isolated replay produced no full-task handoff. [Shared Pi response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:273) · [0xy diagnostic grade](../../runtime/pi/reviewer-eval.ts)

## Proposed experiment

Test one Inkling-compatible generation prefix that explicitly opens the model's reasoning channel, using Splash's template override in an isolated job-builder replay. Keep the evidence packet, system prompt, structured verdict schema and 2,048/3,072 budgets fixed. Advance to live testing only if the template renders and the job and engine both carry 2,048 offline. If this template cannot preserve the Inkling message format, record the incompatibility. Live retention, native usage and verdict quality with an alternative prefix remain unverified. [Splash template loading](/opt/homebrew/opt/splash/libexec/server/server.py:1475)

```mermaid
flowchart LR
  packet(("Same lifecycle request")) --> render["Prepare an explicit reasoning prefix offline"]
  render --> preflight{"Valid prefix and both caps 2048?"}
  preflight -->|No| unsupported(("Template preflight failed"))
  preflight -->|Yes| run["Replay once with the live observer"]
  run --> grade{"Both caps retained, usage within budget and cited verdict?"}
  grade -->|Yes| passed(("Candidate ready for the three-case comparison"))
  grade -->|No| failed(("Record failing stage and request ID"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class passed output
  class unsupported,failed error
```

## Offline result for the explicit prefix

The installed Splash 1.7.4 frontend compiled the structured verdict grammar and prepared two requests on the same observer. Both used the saved system prompt, evidence packet, and output limit. The tagged request added exactly Inkling’s message-opening and thinking tokens, IDs `200001` and `200008`. Every preceding token matched. An ordinary request prepared afterward used the stock template.

| Reconstructed request | Input tokens | Rendered thinking | Job thinking budget | Engine frame thinking budget | Total output cap |
| --- | ---: | --- | ---: | ---: | ---: |
| Stock | 2,969 | false | null | null | 3,072 |
| Explicit prefix | 2,971 | true | 2,048 | 2,048 | 3,072 |

The preflight used real tokenizer, template, grammar and engine-frame code with offline engine capabilities. It reconstructed the reviewer messages from SQLite. The original live turn reported 3,025 input tokens, so the offline counts apply to this matched pair. No tokens were generated. The next live diagnostic must record `prefixVariant=inkling-explicit`, both caps at 2,048, native reasoning usage within the cap and a cited lifecycle verdict. [Run the prefix diagnostic](../../README.md#testing-the-inkling-reasoning-prefix)
