# Smaller reviewer packet reproduced the control failure

One live pair used the narrowed selector on December 10, 11:10–11:13 a.m. Eastern. Splash requests 221 and 222 match the Pi turns and oMLX completions. The earlier pair at 11:06 used the simulated provider. Both live cases used the baseline `62298c1d-dd41-4b3f-96cf-58502c580306`, 16 excerpts, and a 3,072-token output cap. Both requests were admitted without shortening.

| Measurement | Saved control | Altered repair edge |
| --- | --- | --- |
| Trace | `b793760a-6cd3-40dd-a8c9-1bfb3a07060f` | `42547a60-391f-4dd7-b66c-9e73c7509629` |
| Request bytes / input tokens | 9,627 / 3,030 | 9,625 / 3,030 |
| Output tokens / reasoning tokens | 3,072 / 3,070 | 2,094 / 1,923 |
| Visible characters / stop reason | 0 / length | 463 / stop |
| Provider time / verdict | 106.40 s / none | 70.04 s / revise |

The control carried the saved passing parser receipt from tester run `run_b059fcda`. The altered case passed its own parser check and produced a supported revision. It quoted the exact “Limit exceeded” edge to `n_reset` and cited the diagram, the two-repair limit and the branch that blocks the writer on exhaustion. Its detail ends mid-sentence, but the quoted edge and structured citations establish the defect. The saved control produced no finding on diagram quality. Compared with the prior live control, the input fell from 4,087 to 3,030 tokens while the length stop and empty answer persisted. [Prior live pair](5581d76e-live-repair-pair.md)

```mermaid
flowchart LR
  data(("16 excerpts per case")) --> pair["Run both reviewer cases"]
  pair --> which{"Which diagram?"}
  which -->|Saved| control["Spend output budget"]
  control --> exhausted(("Length stop without verdict"))
  which -->|Altered| cite["Cite exhausted repair routed to writer"]
  cite --> detected(("Expected revision recorded"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class data input
  class detected output
  class exhausted error
```

## Proposed experiment

One more identical disposable pair can measure variability. Even if it passes, the narrowed configuration would have one failed pair and one successful pair. Production task `tsk_7befe435` remains blocked at the reviewer. The shared Pi response gate requires an explicit verdict and rejects approval with an unmet criterion. Apply the same principle if the composite criterion is split. [Reference gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:273)

Test two focused judgments against both diagrams. Have one check stage shapes and the path through verification and review, and the other check repair, blocked outcomes and human acceptance. Preserve the passing tester receipt. Combine the two cited results in code. Require both judgments for a ready control and a cited repair defect on the altered diagram before retrying the production slice. This is a proposed experiment awaiting implementation and live verification.

```mermaid
flowchart LR
  packet(("Diagram and scoped evidence")) --> stages["Judge stages and verification"]
  packet --> repair["Judge repair and acceptance"]
  stages --> combine["Combine cited findings"]
  repair --> combine
  combine --> verdict{"What does the evidence establish?"}
  verdict -->|Both met| ready(("Ready for review"))
  verdict -->|Supported defect| revise(("Revision required"))
  verdict -->|Incomplete| blocked(("Missing verdict or evidence"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class ready output
  class revise,blocked error
```
