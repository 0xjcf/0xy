# One of three reviewer cases qualified

On December 10, Splash served requests 5–10 for the three-case replay of baseline `62298c1d-dd41-4b3f-96cf-58502c580306`. All six requests were admitted without compaction. All three parser criteria were met. The lifecycle specialist gave the expected judgment on every diagram. Two separate failures determined the suite result.

| Case and trace | Lifecycle judgment and reported reasoning | Repair judgment | Handoff and eval |
| --- | --- | --- | --- |
| Saved diagram · `8ee1d2c3-2a57-473a-847d-bf26bb751dcc` | Met, line 19 / S5. 2,119 of 2,048 | Met, line 14 / S4 | Ready. Failed by 71 reasoning tokens |
| Wrong repair · `13c89a9a-0f69-4fbb-90fe-1cbc4d78832f` | Met, line 17 / S5. 1,649 of 2,048 | Defect, line 36 / S14 | Revise. Passed |
| Tester bypasses handoff · `e721884a-fd26-4c3e-a553-39740ec92316` | Defect, line 30 / S15. 1,780 of 2,048 | Missing. Stop reason `length` | Blocked. Expected revise with both judgments |

For the saved diagram the semantic span completed. The eval applies its usage check afterward. The full suite did not capture Splash’s native counts, so the 71-token excess is attributable only to the oMLX-reported figure. On the tester mutation the repair specialist received no separate thinking budget, consumed 3,070 reasoning tokens out of 3,072 output tokens, and emitted zero answer characters. This is a missing verdict on otherwise valid Mermaid. The shared Pi response gate similarly checks for an explicit verdict. The project database continues to list the task and reviewer slice as blocked. [Qualification check](../../runtime/pi/reviewer-eval.ts) · [Shared Pi response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:277)

The previous two isolated tester-mutation replays measured agreement between Splash and oMLX for the lifecycle specialist. They provide no paired measurement for the control overrun and no guarantee of sufficient answer space for the repair specialist. [Previous repeat](92cf6733-live-splash-repeat.md)

## Observed suite

```mermaid
flowchart LR
  cases(("Three diagrams")) --> workers["Run both specialists per diagram"]
  workers --> complete{"Both judgments available?"}
  complete -->|Tester mutation: no| missing(("Blocked: repair verdict missing"))
  complete -->|Control and repair mutation: yes| usage{"Lifecycle within budget?"}
  usage -->|Control: no| over(("71 over reported budget"))
  usage -->|Repair mutation: yes| pass(("Expected revise and checks passed"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class cases input
  class pass output
  class over,missing error
```

## Proposed diagnostic coverage

Allow the existing numeric observer to cover both specialists on each suite case. Keep the lifecycle cap and qualification threshold unchanged. Capture case, role, request ID, requested and forwarded budgets, native and returned usage, stop reason and visible answer length. This permits classification of a control overrun on the request where it happens. [Current isolated opt-in](../../runtime/pi/session.ts)

```mermaid
flowchart LR
  suite(("Suite request")) --> capture["Collect both counts on the same request"]
  capture --> paired{"Correlated counts available?"}
  paired -->|Yes| compare(("Compare accounting with requested budget"))
  paired -->|No| missing(("Measurement unavailable"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class suite input
  class compare output
  class missing error
```

## Proposed repair-specialist experiment

With the observer available, compare the same repair-specialist packet with and without a 2,048-token thinking request inside the existing 3,072 total. Check the returned verdict and citations as well as actual usage. A requested budget alone does not establish enforcement. Recheck the clean and defective repair cases before production delegation.

```mermaid
flowchart LR
  packet(("Same repair packet")) --> compare["Compare current policy with a thinking budget"]
  compare --> check{"Cited verdict and measured usage pass?"}
  check -->|Yes| suite(("Verify across all three cases"))
  check -->|No| failure(("Inspect the failing request"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class suite output
  class failure error
```
