# Both mutations were detected. One peer verdict ran out of output.

**Two of three live replay cases passed. Production delegation is still on hold.** On December 10, 2026, from 12:55 to 1:02 p.m. Eastern, oMLX/Splash served requests 241–246 for the saved assignment `62298c1d-dd41-4b3f-96cf-58502c580306`. All six requests were admitted without shortening. The largest used 10,591 of 24,576 request bytes. Each specialist had a 3,072-token output cap. The control reused its passing Mermaid receipt, and each altered copy produced a fresh passing receipt.

| Case and trace | Lifecycle | Repair and acceptance | Combined / eval |
| --- | --- | --- | --- |
| Control · `89cdf2dc-2651-4502-9812-c742965906f6` | Met. Line 19 is the task-ready circle. S5 checks pending slices before setting task status to review. | Met. Line 14 asks whether the writer is within two repairs. S4 sets the limit to two. | Ready / pass |
| Exhausted repair resets writer · `c161f71a-63a6-4aa0-bda6-a00208005091` | Length stop, 3,070 reasoning tokens out of 3,072 output tokens, zero visible answer characters. Host recorded missing. | Defect. Line 36 sends the exhausted writer to reset. S14 sets its status to blocked after the limit. | Blocked / fail |
| Tester bypasses handoff · `d8c48883-6050-4a34-ad70-697816a0412f` | Defect. Line 30 sends tester evidence directly to task readiness. S13 records the intervening handoff decision. | Met. Line 14 and S4 agree on the repair limit. | Revise / pass |

The previous suite passed only the control. This time each specialist identified its own mutation, and repair passed the tester mutation it had previously claimed. The repair case again lacked a lifecycle pass, this time because generation ended before any verdict. Comparing its saved lifecycle packet with the control showed identical ownership lists, implementation excerpts and assignment fields. The full diagram still exposed the changed repair edge. These traces establish output exhaustion but cannot establish which input caused the extra reasoning. The earlier fixture replay passed all three cases. [Previous live review and fixture verification](b27d2bea-live-single-finding.md)

The shared Pi response gate requires a reviewer verdict and flags approval with unmet criteria. The production router should likewise preserve the observed repair defect and keep the combined judgment incomplete when a required reviewer produces no verdict. The production DB still shows `tsk_7befe435` and `slc_b9f942b0` blocked, with documenter and tester in review. [Shared Pi reviewer gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:273)

## Observed flow

```mermaid
flowchart LR
  suite(("Three live cases")) --> run["Run lifecycle and repair reviewers"]
  run --> c{"Which diagram?"}
  c -->|Control| ok(("Both met · ready"))
  c -->|Tester bypass| owner["Lifecycle cites line 30 and repair passes"]
  owner --> revise(("Revise · pass"))
  c -->|Exhausted repair| defect["Repair cites line 36"]
  defect --> incomplete["Lifecycle reaches length limit before verdict"]
  incomplete --> blocked(("Blocked · fail"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class suite input
  class ok,revise output
  class blocked error
```

## Proposed experiment

Replay the same failing lifecycle packet with a request-level `thinking_budget` of 2,048 inside the existing 3,072-token cap. The successful lifecycle control used 2,024 reasoning tokens and the tester mutation used 1,404. The proposed limit leaves 1,024 tokens for a visible verdict if enforced. The current verdict request sets reasoning effort to none and disables thinking in template arguments. oMLX separately resolves a numeric request budget and its adapter forwards it as `thinking_token_budget` on supported Splash versions. The configured binary reports 1.7.4, above the adapter’s 1.3.2 threshold. This source check establishes a supported request path. Live enforcement and verdict quality still need measurement. [Pi request settings](../../runtime/pi/limits.mjs#L260) · [oMLX budget resolution](/Applications/oMLX.app/Contents/Resources/omlx/server.py:2118) · [Splash adapter](/Applications/oMLX.app/Contents/Resources/omlx/engine/splash.py:1624)

```mermaid
flowchart LR
  packet(("Saved failing lifecycle packet")) --> cap["Set and trace lifecycle thinking budget"]
  cap --> measured{"Cap honored and cited lifecycle pass?"}
  measured -->|No| investigate(("Inspect effective request and verdict"))
  measured -->|Yes| suite["Run control and both mutations at the same total cap"]
  suite --> valid{"All three handoffs and owner judgments correct?"}
  valid -->|Yes| eligible(("Eligible for production delegation"))
  valid -->|No| hold(("Keep production on hold"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class eligible output
  class hold,investigate error
```

## Implementation and verification

Pi now sends oMLX a numeric `thinking_budget` on lifecycle verdict requests. At the default 3,072-token output cap, the requested budget is 2,048. For smaller caps the budget is at most two thirds of the effective request limit. The request trace records the outgoing budget. The specialist eval report pairs it with reported reasoning usage, visible answer length and stop reason. An overrun or unavailable lifecycle measurement prevents a passing eval even when the host accepted the verdict.

The replay of the exhausted-repair mutation reproduced the lifecycle packet hash from `c161f71a-63a6-4aa0-bda6-a00208005091`. The live attempt from this workspace recorded the two token limits and ended at connection setup with `EPERM` on local port 8000 (trace `36cb02c3-81dd-421c-8b83-3cb982420b4e`). Actual Splash enforcement still needs a live measurement.

Using the same saved production assignment, the Pi transport fixture checked the budget on the outgoing request. The control returned ready (`f307cc4e-5f2f-49cf-a3e9-fc63d223045e`), and the repair and tester-edge mutations returned revise from their respective owners (`11b27a57-d576-4696-91c6-e1033e9beef5`, `ef514a29-16e9-4a3f-b87f-a61e1b931582`). A separate regression case returned a valid verdict with 2,049 reported reasoning tokens and verified that the eval failed.
