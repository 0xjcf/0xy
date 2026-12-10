# Live reviewer replay after requiring one lifecycle finding

**One of three cases passed. Hold production delegation.** On December 10, 2026, from 12:38 to 12:42 p.m. Eastern, Splash served requests 235–240 for the saved assignment `62298c1d-dd41-4b3f-96cf-58502c580306`. Lifecycle returned one finding in every case, up from zero in all three previous cases. All six requests were admitted without shortening, and all six generations ended with `stop` within the 3,072-token cap. The previous repair specialist length stop did not recur. [Previous live replay and fixture results](4c825313-live-lifecycle.md)

| Case | Lifecycle | Repair and acceptance | Handoff and eval |
| --- | --- | --- | --- |
| Saved diagram · `b27d2bea-d9a1-4e3f-8825-13fae2aecce2` | Met, 168 output tokens. Cited the Ready edge into the saved handoff and S15, where the router saves it and moves the slice to review. | Met, 1,222 tokens. Cited the diagram, repair limit and acceptance policy. | Ready · pass |
| Exhausted repair resets writer · `bfda115e-ec1a-4642-a584-9e46be830447` | Missing, 71 tokens. Returned detail `placeholder`, transition `readiness` and empty evidence fields for the line and reference. The host rejected the nonempty transition on a missing finding. | Defect, 1,301 tokens. Quoted the altered limit-exceeded edge and cited both the limit and the block branch (S4 and S14). | Blocked · fail |
| Tester bypasses handoff · `a19815e1-ab90-4da1-9d70-ab48b0606161` | Defect, 922 tokens. Quoted the tester’s edge directly to task readiness and cited S13, where the router records the handoff decision. | Defect, 2,091 tokens. Quoted that same tester edge and explained that tester-requested revisions could then bypass repair. | Revise · fail on specialist ownership |

The control reused the saved passing parser receipt. Each altered diagram had its own passing receipt. A direct diff of the captured diagrams confirmed exactly one changed edge per mutation. On the repair mutation the normal path was identical to the control. Lifecycle supplied no missing fact. On the tester mutation repair identified a plausible downstream consequence, but the quoted edge belongs to lifecycle. The combined revise decision was appropriate and the isolation test correctly failed. The control's repair detail also ends mid-identifier; its structured outcome and citations are present.

```mermaid
flowchart LR
  i(("Three live replays")) --> run["Run both specialists"]
  run --> c{"Which diagram?"}
  c -->|Control| ready(("Both met, ready"))
  c -->|Repair edge changed| missing["Lifecycle returns placeholder, repair cites defect"]
  missing --> blocked(("Blocked, eval failed"))
  c -->|Tester edge changed| dup["Both specialists cite the tester edge"]
  dup --> fail(("Revise, ownership eval failed"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class i input
  class ready output
  class blocked,fail error
```

## Proposed next experiment

Give each specialist a deterministic list of the diagram statements it owns, paired with relevant implementation references. Keep the full diagram for context. A defect should identify the owned statement that needs changing. A downstream consequence can be part of the explanation. Give lifecycle a separate explicit missing-evidence response that names the absent fact and omits witness fields. Preserve host validation and keep unsupported judgments blocked. These changes target evidence selection and finding ownership. A higher budget would not have fixed either observed failure.

The shared Pi response gate checks whether a reviewer’s approval agrees with its reported acceptance criteria. Apply that principle at the specialist boundary by checking whether the quoted defect belongs to its assigned criterion. The existing 0xy repair validator checks that the quoted line exists in the diagram; the live tester mutation demonstrates why that alone permits a duplicate verdict. [Shared Pi response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:279) · [0xy finding validation](../../runtime/pi/workflow-review.mjs#L299)

```mermaid
flowchart LR
  packet(("Diagram and implementation excerpts")) --> scope["List statements and references owned by each specialist"]
  scope --> judge["Review the assigned criterion"]
  judge --> evidence{"Evidence sufficient?"}
  evidence -->|No| missing["Identify the missing fact"]
  missing --> blocked(("Blocked for missing evidence"))
  evidence -->|Yes| validate["Check owned statement and implementation citation"]
  validate --> valid{"Supported judgment?"}
  valid -->|Yes| combine(("Cited judgment for aggregation"))
  valid -->|No| invalid(("Unsupported finding"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class combine output
  class blocked,invalid error
```

The proposed ownership change still needs implementation and a live replay. Use the same saved assignment, three diagrams and budget. Require both specialists to pass the control, and only the owning specialist to report the changed edge in each mutation. The production database still shows task `tsk_7befe435` and reviewer `slc_b9f942b0` blocked, with the documenter and tester in review.

## Implementation and verification

Each fresh specialist now receives the full diagram and its own numbered node and edge statements, grouped with matching implementation or policy references. Both the provider schema and the host check the selected line and reference against this assignment. The host resolves the selected line to the exact diagram text for the handoff. A missing finding has a dedicated field for the absent fact. Placeholder answers and out-of-scope citations block the handoff.

Checked the captured lifecycle placeholder and the repair specialist’s tester-edge citation from the two failed cases. The host rejected both. The same production assignment was also replayed through Pi with fixture model responses and the real Mermaid verifier for each altered diagram.

| Case | Lifecycle | Repair and acceptance | Handoff | Fixture trace |
| --- | --- | --- | --- | --- |
| Control | Met | Met | Ready | `8c07c392-9460-4156-8dd7-11e828a91380` |
| Exhausted repair resets writer | Met | Defect | Revise | `08f20fc1-912b-4507-a870-0c6dee588d52` |
| Tester bypasses handoff | Defect | Met | Revise | `8e9d4389-4f0e-44de-aef4-835a6ff4b836` |

The recorded ownership lists were disjoint in every case. For each mutation, the unaffected specialist’s owned statements and permitted references matched its control. The largest request used 10,591 of 24,576 bytes. Live Inkling qualification is pending. The workspace replay received `EPERM` connecting to the oMLX endpoint before generation.
