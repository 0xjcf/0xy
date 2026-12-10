# Both specialists finished. The lifecycle judgments failed the pair.

On December 10, 11:32–11:36 a.m. Eastern, oMLX/Splash served requests 225–228 for an isolated replay of production trace `62298c1d-dd41-4b3f-96cf-58502c580306`. All four tool-free workers received their evidence without compaction, had a 3,072-token cap, and returned JSON with stop reason `stop`. Both Mermaid checks had passing receipts. The earlier combined reviewer exhausted its output cap on the control twice. [Previous live pair](626e6fbd-live-pair-repeat.md)

| Case | Lifecycle, 7 excerpts | Repair and acceptance, 8 excerpts | Combined handoff / eval |
| --- | --- | --- | --- |
| Saved control · `a38155f5-ae11-4ab2-98a6-0eb3a9414966` | Proposed met, cited S1 alone, validation failed. 1,476 output tokens. | Ready, cited diagram, acceptance policy and repair-limit implementation. 1,299 tokens. | Blocked / failed |
| Altered repair · `32a9a910-5e3f-4f7c-936a-615c2b2f8b18` | Revise on the altered repair edge, outside its normal-path assignment. 1,896 tokens. | Revise on the same edge, supported by the repair limit and router branch. 891 tokens. | Revise / failed |

The control lifecycle answer listed node shapes. Its sources array contained only the diagram. Its packet supplied planning, dispatch and ready-handoff references, but its finding made no comparison with them. The runtime recorded a missing judgment. On the altered copy, lifecycle quoted `n_repair -->|"Limit exceeded"| n_reset` and cited S13. S13 shows how a revision identifies the upstream writer and records a handoff. It does not establish the repair limit. The validator accepted the finding because its line existed and it cited an implementation reference. The paired eval caught the ownership error. The repair specialist correctly cited S4 (limit of two) and S14 (block the writer after exhaustion).

Both specialists saw the full diagram and identical task constraints. Lifecycle also received a handoff excerpt containing revision code. Those are concrete opportunities to narrow its assignment, although the trace cannot establish which input caused the decision. A secondary formatting discrepancy appeared on the control: repair supplied a lengthy `artifactLine` for a met outcome despite the empty-string instruction. The validator only checks the quoted line for defects. [Lifecycle prompt](../../agents/templates/workflow-lifecycle.md) · [Output contract](../../agents/templates/workflow-review-output.md) · [Validator](../../runtime/pi/workflow-review.mjs)

```mermaid
flowchart LR
  input(("Live pair")) --> workers["Run both specialists on each diagram"]
  workers --> variant{"Which diagram?"}
  variant -->|Control| cite["Lifecycle cites diagram only"]
  cite --> blocked(("Blocked despite ready repair judgment"))
  variant -->|Altered| dup["Both reviewers flag repair edge"]
  dup --> failed(("Revise handoff fails ownership check"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class input input
  class blocked,failed error
```

## Proposed lifecycle review change

Give lifecycle a bounded question about the normal path from planning through the saved ready handoff. Have it identify a specific normal-path node or edge and the implementation reference supporting that transition in separate required fields. Keep the full diagram available for citation and identify repair branches as the other reviewer's responsibility. Validate the reference against the assigned transition before a defect routes to the writer. The shared Pi response gate also checks reviewer approval against unmet criteria. Here, a valid source ID alone conveyed too little about which criterion the evidence supported. [Shared response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:273)

```mermaid
flowchart LR
  data(("Diagram and normal-path references")) --> judge["Compare assigned transition with implementation"]
  judge --> supported{"Evidence supports an in-scope judgment?"}
  supported -->|Yes| combine["Combine with repair judgment and parser receipt"]
  supported -->|No| missing(("Incomplete lifecycle evidence"))
  combine --> verdict(("Cited handoff"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class data input
  class verdict output
  class missing error
```

Verify on the original control and repair mutation, then on a parser-valid normal-path mutation, such as bypassing verification before review. Expect both specialists to pass the control and only the responsible specialist to flag each mutation. This remains a proposed experiment. Production task `tsk_7befe435` is still blocked at reviewer `slc_b9f942b0`; the documenter and tester are in review.

## Implementation and replay

Lifecycle now returns a transition, an exact diagram line and a separate implementation reference for both met and defect. The gate checks the line inside the Mermaid block and matches its origin to planning, dispatch, handoff or readiness in the project template. Each group accepts only captured excerpts containing its implementation operation. The reviewer still judges whether the line and excerpt agree. An unsupported judgment becomes missing and blocks the combined handoff. The lifecycle packet retains the full diagram and includes only the handoff event line from the excerpt that previously mixed handoff and revision logic.

Replayed the saved production packet from `62298c1d-dd41-4b3f-96cf-58502c580306` through Pi with fixture model responses. Both isolated mutations passed the real Mermaid parser.

| Case | Lifecycle | Repair and acceptance | Handoff | Fixture trace |
| --- | --- | --- | --- | --- |
| Saved diagram | Met | Met | Ready | `a36e83c6-57c8-4dd3-884c-2f56e0397590` |
| Exhausted repair resets writer | Met | Defect | Revise | `53b9a540-98cc-4c3e-9121-c75fd258cf25` |
| Tester evidence skips the validated handoff | Defect | Met | Revise | `cca078cd-9d90-4510-a1df-10ee03288039` |

The live replay from this workspace stopped at connection setup with `connect EPERM 127.0.0.1:8000`. To measure Inkling’s judgments from the Pi terminal, append `--include-lifecycle` to the existing `--repair-pair` replay of that production packet. The eval writes each case to a disposable workspace and separate trace database.
