# Lifecycle returned zero findings in all three live replays

On December 10, 2026, from 12:24 to 12:27 p.m. Eastern, Splash served requests 229–234 for three isolated replays of the same saved production assignment, `62298c1d-dd41-4b3f-96cf-58502c580306`. Each specialist received one admitted request with a 3,072-token output cap. No tool results were shortened. All three cases had passing Mermaid receipts. The control reused the saved tester receipt and each altered copy had a fresh parser receipt.

| Case and trace ID | Lifecycle | Repair and acceptance | Combined handoff |
| --- | --- | --- | --- |
| Control · `4c825313-9f29-49ae-bcd7-ad726171e093` | Empty findings, 20 output tokens, stop | Met, 991 output tokens. Cited the diagram, limit, router and acceptance policy. | Blocked |
| Exhausted repair resets writer · `44595505-8e0d-4e8d-9777-ab135288dc72` | Empty findings, 23 output tokens, stop | Defect, 745 output tokens. Quoted `n_repair -->\|"Limit exceeded"\| n_reset` and cited the limit and the router branch. | Blocked |
| Tester evidence skips handoff · `b688cf14-ad38-4ec4-9e68-9f25725a6dd5` | Empty findings, 23 output tokens, stop | Missing. Length stop, 3,070 reasoning tokens out of 3,072 output tokens, zero visible answer characters. | Blocked |

Lifecycle returned `{"findings":[]}` in every case, with whitespace differences. It supplied zero diagram lines and zero implementation references. The host rejected the count before the new evidence checks could run. The model's response satisfies the output schema because the findings array has no minimum length. A local call to the production validator reproduced the rejection on the recorded answer. This explains how the empty response could pass the schema and still fail the handoff. The trace cannot establish why the model chose that response. [Provider schema and host validation](../../runtime/pi/workflow-review.mjs)

The repair specialist correctly caught the exhausted-repair mutation, citing `runtime/pi/route-policy.ts` lines 1–3 and `runtime/pi/route.ts` lines 221–224. Its length stop on the tester mutation is a separate failure. The trace contains no repair verdict for that case. Previously all three fixture replays produced the expected handoffs; those fixtures supplied nonempty model answers. The shared Pi subagent response gate also checks the actual reviewer verdict and rejects approval with unmet criteria. Keep the equivalent host checks when tightening the generation schema. [Fixture replay and prior live comparison](a38155f5-live-specialists.md) · [Shared Pi response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:273)

## Observed flow

```mermaid
flowchart LR
  cases(("Three parser-passing diagrams")) --> run["Run both specialists per diagram"]
  run --> life["Lifecycle returns an empty findings array on all three"]
  life --> missing["Host records missing lifecycle judgment"]
  run --> which{"Repair specialist case?"}
  which -->|Control| met(("Met"))
  which -->|Repair mutation| defect(("Cited repair defect"))
  which -->|Tester mutation| length(("Output cap reached"))
  met --> combine["Combine judgments"]
  defect --> combine
  length --> combine
  missing --> combine
  combine --> blocked(("All three handoffs blocked"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class cases input
  class met,defect output
  class length,blocked error
```

## Proposed change and live qualification

Require exactly one lifecycle finding in the provider schema for its single assigned check. Keep the explicit missing outcome, the host evidence checks and the current budget. Test the three captured empty answers against that schema and a supported finding through the host. Replay the same three cases on oMLX and verify the effective constraint there. Track the repair specialist's stop reason separately. Production qualification requires the control to return ready and each mutation to return revise with a cited defect from its owner and met from the other specialist.

```mermaid
flowchart LR
  assignment(("One lifecycle check")) --> schema["Constrain output to exactly one finding"]
  schema --> validate["Validate transition, diagram line and implementation reference"]
  validate --> suite["Compare both specialists across all three live cases"]
  suite --> gate{"All expected verdicts and citations present?"}
  gate -->|Yes| eligible(("Production reviewer eligible"))
  gate -->|No| keep(("Keep production delegation on hold"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class assignment input
  class eligible output
  class keep error
```

The production database still records task `tsk_7befe435` and reviewer slice `slc_b9f942b0` as blocked. The documenter and tester slices are in review.

## Implementation and verification

The lifecycle provider schema now sets `minItems` and `maxItems` to one. All three captured empty answers failed validation against the updated schema. A single explicit `missing` finding passed schema validation and the host routed it to blocked.

Replaying the saved production assignment with fixture model responses produced ready for the control (`ffb55287-1ab5-4034-8e37-b0e53b0f6a04`), revise from the repair specialist for the exhausted-repair mutation (`536951d9-fba9-4bb0-a2a2-6cb3129e12e1`), and revise from lifecycle for the skipped handoff (`6e892ad0-1634-4b67-90b1-ae51403af791`). The fixture checked the bounds on the outgoing Pi request. Live verification is pending because the workspace connection to oMLX returned `EPERM` before generation.
