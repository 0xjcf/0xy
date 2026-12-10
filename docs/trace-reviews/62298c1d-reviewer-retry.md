# Full reviewer retry reproduced output exhaustion

Trace `62298c1d-dd41-4b3f-96cf-58502c580306` · reviewer run `run_26af1c15` · task `tsk_7befe435`.

## Observed live

Pi continued parent session `01a25d9f-314a-75e3-97a4-2d5401045ead` and dispatched the existing reviewer slice. The retry and the [first full verdict attempt](831575c2-verdict-output.md) had the same system prompt hash, 24 supplied excerpts, tool-free verdict phase, 13,946-byte admitted request, and 1,536-token allowance. The only difference in their saved assignment packets was a README citation moving from line 160 to 162. Splash request 214 saw 4,627 input tokens, including 192 cached, and logged effort none. Pi recorded 1,534 reasoning tokens, 1,536 output tokens, no visible answer and a length stop. The task is blocked. SQLite shows no active worker.

The retry packet contained the original passing parser receipt from tester run `run_b059fcda`, tool call `ba29f893-1d8b-48d0-87c6-e8b69720db1b`. The reviewer's empty local checks list counts checks executed in this worker. The incoming receipts are stored separately. No answer reached citation validation.

```mermaid
flowchart LR
  packet(("Diagram, 23 references and passing receipt")) --> review["Dispatch reviewer"]
  review --> answer{"Visible answer within 1536 tokens?"}
  answer -->|No, length stop| blocked(("Task blocked before citation validation"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class blocked error
```

## Assessment of the suggested fix

The smaller [live eval](d2c76e11-live-reviewer.md) changed both the artifact and the assignment. It yielded 583 visible characters using 302 output tokens. The parser finding cited the diagram in its structured sources. The passing receipt was already in that fixture. Read-only replay validated the model's separate semantic finding against the fixture diagram and policy. Shrinking the original assignment or increasing its output cap has not been tested in isolation.

The amendment API accepts pending, undispatched tasks. Its fields cover briefs, checks and slice assignments. Output caps are role settings. The suggested amendment cannot be applied to this blocked, previously dispatched task. [Amendment guard](../../runtime/pi/task-review.ts#L182) · [Role budgets](../../runtime/budgets.ts)

## Proposed verification before another production retry

The shared Pi response gate checks tester PASS claims against observed check executions. Use the same evidence boundary in 0xy. Validate the upstream executable receipt in code, and ask the reviewer for the semantic finding only. Compare the existing and criterion-focused packets on a disposable copy with the actual diagram, same policy, model and output cap. Include a parser-valid diagram with a deliberately wrong lifecycle edge. Passing requires a supported judgment on the real diagram and a cited defect on the altered diagram. This experiment and the resulting full-task handoff remain unverified. [Reference response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:225)

```mermaid
flowchart LR
  fixture(("Full diagram and saved evidence")) --> gate{"Valid passing tester receipt?"}
  gate -->|No| fail(("Missing or failed executable check"))
  gate -->|Yes| compare["Test both evidence packets at the same cap"]
  compare --> judge{"Correct cited judgments on both diagrams?"}
  judge -->|Yes| ready(("Candidate for live reviewer retry"))
  judge -->|No| gap(("Record the remaining failure"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class fixture input
  class ready output
  class fail,gap error
```
