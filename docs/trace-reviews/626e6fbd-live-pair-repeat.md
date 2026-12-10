# Second live pair repeated the control failure

On December 10 from 11:15 to 11:18 a.m. Eastern, Splash requests 223 and 224 served two fresh reviewer invocations on oMLX. Both used 16 excerpts and a 3,072-token output cap. The saved system prompt and each case's user packet matched the corresponding hashes from the [first narrowed pair](b793760a-narrowed-live-pair.md). Both requests were admitted in full.

| Live case | Trace | Output / reasoning tokens | Visible characters | Provider time | Result |
| --- | --- | ---: | ---: | ---: | --- |
| Saved diagram | `626e6fbd-6b66-4590-baaa-f46332b1946d` | 3,072 / 3,070 | 0 | 99.65 s | Length stop, no verdict |
| Altered repair edge | `7e7a21c2-c491-4895-97fe-1e0b2646262d` | 1,178 / 1,012 | 461 | 45.45 s | Validated revise |

The tester receipt passed for each diagram. On the altered copy, Inkling quoted `n_repair -->|"Limit exceeded"| n_reset` and cited the diagram, the two-repair limit, and the router branch that blocks the writer on exhaustion. The detail ends mid-sentence, but the first sentence explains the defect and the structured citations support it. The control stopped before any answer text. Across the two live pairs, the altered diagram received two supported revisions and the saved diagram received zero verdicts. Neither pair met the production retry criterion. SQLite still shows the documenter and tester in review and reviewer `slc_b9f942b0` blocked on task `tsk_7befe435`.

```mermaid
flowchart LR
  inputs(("Saved and altered diagrams")) --> pair["Repeat live review with the same packets"]
  pair --> which{"Which case?"}
  which -->|Saved diagram| stop(("Output limit reached before verdict"))
  which -->|Altered repair edge| revise(("Cited revision returned"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class inputs input
  class revise output
  class stop error
```

## Next experiment

Retire identical reruns for this configuration. Test the earlier proposal to give two fresh reviewers narrower questions and matching excerpts. One judges stage shapes and the path through verification and review. The other judges repair, blocked outcomes and final acceptance. Keep the executable receipt attached in code. Record each judgment and its token usage separately. Require two supported ready judgments on the saved diagram and a cited repair defect on the altered copy. Track the combined tokens and elapsed time because each case will use two invocations.

The shared Pi response gate requires an explicit reviewer verdict and rejects approval when a criterion is unmet. The combined handoff should likewise prevent readiness when either judgment is absent. The split remains a proposed experiment awaiting implementation and live verification. [Shared response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:273)

```mermaid
flowchart LR
  evidence(("Diagram and assigned criteria")) --> stages["Judge stages and verification"]
  evidence --> repair["Judge repair and acceptance"]
  stages --> combine["Collect cited judgments and tester receipt"]
  repair --> combine
  combine --> result{"What is supported?"}
  result -->|Both met| ready(("Ready for review"))
  result -->|Confirmed defect| change(("Writer revision"))
  result -->|Incomplete evidence| missing(("Blocked handoff"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class evidence input
  class ready output
  class change,missing error
```

## Specialist implementation

The existing slice now dispatches a lifecycle reviewer and a repair/acceptance reviewer in separate tool-free Pi sessions. The combined handoff keeps the original acceptance check ID, both cited judgments and the tester receipt. New plans can give each specialist its own reviewer slice. The paired eval reports each instance's settings, elapsed time, token use and verdict. [Reviewer eval instructions](../../README.md#measuring-runs)

With simulated oMLX responses, both specialists passed the saved control and only repair/acceptance requested revision on the altered diagram. A simulated lifecycle length stop produced a blocked combined handoff even when the repair reviewer passed. Running the normal reviewer slice entry point against a disposable copy of the factory database recorded both judgments and moved the copied task to review. Live attempts from the restricted workspace encountered EPERM before inference. A host run of the paired eval is still required to measure Inkling's specialist verdicts.
