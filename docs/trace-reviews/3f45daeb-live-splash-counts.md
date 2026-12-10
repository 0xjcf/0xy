# Splash and oMLX counted 2,032 reasoning tokens on the tester mutation

The isolated live replay on December 10 passed. Trace `3f45daeb-ee58-4821-be0f-89d81f010c18` used the same two specialist packets as the earlier tester mutation. Each specialist finished in one admitted request with a visible verdict and zero shortened results. The mutation’s Mermaid parser receipt passed. [Previous three-case run](f2686e2c-live-thinking-budget.md)

| Lifecycle measurement | Previous mutation | Instrumented replay |
| --- | ---: | ---: |
| Pi requested thinking budget | 2,048 | 2,048 |
| Budget forwarded to Splash | Unknown | 2,048 |
| Native Splash reasoning tokens | Unknown | 2,032 |
| oMLX reported reasoning tokens | 2,470 | 2,032 |
| Total output tokens | 2,610 | 2,176 |

The observer matched request `29eec426-e635-44f2-a209-54e1231bd478` across oMLX and its Splash adapter. Both counts landed 16 tokens below the request. The previous 422-token overrun remains unexplained because that request lacks a native measurement. Agreement on this replay establishes neither hard-cap enforcement nor an accounting error on the earlier run.

The lifecycle reviewer cited line 30 of the mutated diagram and S15 in `runtime/pi/route.ts`. The tester path skipped saving the accepted handoff and jumped to task readiness. The repair reviewer cited line 36 and S14 and correctly found that exhausted repairs still block. The combined verdict was `revise`. This agrees with the shared Pi review gate, which rejects approval when a criterion is unmet. The factory database still records the production reviewer and task as blocked. [Shared response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:280)

## Observed replay

```mermaid
flowchart LR
  mutation(("Tester skips handoff")) --> verify["Parse diagram and review both criteria"]
  verify --> decision{"Any criterion unmet?"}
  decision -->|Yes, lifecycle| revise["Return revise with the cited defect"]
  revise --> measure["Compare budget and both reasoning counts"]
  measure --> passed(("Expected verdict and usage within budget"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  class mutation input
  class passed output
```

## Proposed repeat

Run the same isolated diagnostic once more while the observer is active. An overrun with both counters will distinguish a native overrun from a difference in accounting. A second pass would support returning to the three-case qualification replay. Reassess after that repeat. [Diagnostic command](../../README.md#diagnosing-the-lifecycle-thinking-budget)

```mermaid
flowchart LR
  packet(("Same mutation and budgets")) --> replay["Replay once with observer"]
  replay --> result{"Verdict, forwarding and both counts pass?"}
  result -->|Yes| suite(("Resume three-case qualification"))
  result -->|No| diagnose["Inspect verdict and request-linked counts"]
  diagnose --> failed(("Record failure or missing evidence"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class suite output
  class failed error
```
