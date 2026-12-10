# Inkling retained the thinking budget and returned a cited verdict

Live eval trace `36977699-1e70-4354-a49c-0110d8c5a5bb` passed on December 10 at 16:14 EST. It replayed the wrong-repair diagram from `62298c1d-dd41-4b3f-96cf-58502c580306` with only the lifecycle specialist. Request `2cc0c364-e924-4fca-a515-4202cbabacbd` carried the `inkling-explicit` prefix. The job and engine both received the requested 2,048-token thinking budget. Splash counted exactly 2,048 reasoning tokens, oMLX agreed, and the turn returned a visible verdict with stop reason `stop`. The trace records usage and configured limits. It contains no separate engine cutoff event.

| Live measurement | Stock, `2115ef41` | Explicit prefix, `36977699` |
| --- | ---: | ---: |
| Input tokens | 3,025 | 3,027 |
| Thinking open on the rendered job | false | true |
| Job / engine thinking budget | null / null | 2,048 / 2,048 |
| Native reasoning / total output tokens | 1,798 / 1,932 | 2,048 / 2,157 |
| Visible answer | 395 characters | 309 characters |
| Lifecycle judgment | Met, diagram line 16 and S15 | Met, diagram line 19 and S5 |
| Persisted eval grade | Failed budget check | Passed |

Both turns used Inkling-2-Mini-4bit, the same saved prompt and evidence packet hashes, zero tools, and a 3,072-token total output cap. Each request was admitted at 10,612 bytes without compaction. The earlier offline comparison verified that adding just the two Inkling opening tokens installed the cap in the reconstructed engine frame. This live replay confirms retention and a usable verdict on one case. [Stock trace and offline comparison](2115ef41-live-splash-job.md)

The parser receipt passed. The lifecycle reviewer identified line 19’s circle as the ready-for-review output and cited S5. The router moves a dispatched task to review when all slices are in review or done. The injected defect belongs to the repair specialist, which was outside this replay. The shared Pi response gate requires a reviewer verdict and checks approval against unmet criteria. Applied here, the lifecycle finding supplies evidence for readiness. A full handoff still needs an independent finding on repair. [Router outcome](../../runtime/pi/route.ts#L258) · [Shared Pi response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:273)

## Observed live flow

```mermaid
flowchart LR
  packet(("Wrong-repair diagram")) --> prepare["Prepare lifecycle request with explicit prefix"]
  prepare --> retain["Record 2048 on both job and engine"]
  retain --> generate["Generate verdict using 2048 reasoning tokens"]
  generate --> check{"Within cap and cited lifecycle finding?"}
  check -->|Yes, observed| pass(("Isolated eval passed"))
  check -->|No| fail(("Isolated eval fails"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class pass output
  class fail error
```

## Proposed three-case comparison

Extend the eval to select and record stock versus explicit-prefix treatment for the lifecycle specialist across three matched cases. Keep the repair specialist on its current policy in both arms. The existing suite uses the usage-only probe, while only the isolated diagnostic requests job observation. Running the existing suite against the candidate observer would therefore miss the intervention. Verify the assigned prefix, job and engine budgets in each arm before grading native usage and the combined handoff. Expected outcomes are ready on the saved diagram, revise with the repair defect on wrong-repair, and revise with the lifecycle defect on the tester bypass. This comparison and production delegation still await live verification. [Eval dispatch](../../runtime/eval.ts) · [Worker probe selection](../../runtime/pi/session.ts) · [Request tagging](../../runtime/pi/omlx-budget-probe.py)

```mermaid
flowchart LR
  cases(("Three saved cases")) --> pair["Run stock and explicit-prefix lifecycle reviews with identical repair policy"]
  pair --> identity{"Did each arm receive its assigned configuration?"}
  identity -->|No| invalid(("Invalid comparison"))
  identity -->|Yes| grade["Compare usage, citations and combined verdicts"]
  grade --> qualify{"Candidate within budget and correct on all three?"}
  qualify -->|Yes| ready(("Candidate qualifies for production trial"))
  qualify -->|No| failed(("Retain failing case for diagnosis"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class cases input
  class ready output
  class invalid,failed error
```

The comparison is implemented as `--compare-lifecycle-prefix`. The installed Splash job builder reproduced tagged stock and explicit-prefix jobs on one observer. A simulated three-case run qualified a correctly configured candidate across a measured stock overrun, and rejected a candidate that produced the expected verdicts with the prefix missing. The live three-case result is pending. [Run the comparison](../../README.md#comparing-the-lifecycle-prefix-across-three-cases)
