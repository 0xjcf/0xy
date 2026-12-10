# First kanban planning sessions

On December 10 the user asked Pi to plan one read-only board task for delivery project `prj_ef2400d6` and present the saved brief before execution. The accepted diagram task `tsk_7befe435` was already done. Its acceptance trace is `81aa205a-4be6-454a-a7f6-6f78343bb46e`.

## Observed live

| Local time | Pi session or factory trace | Outcome |
|---|---|---|
| 18:07 | Session `01a26236-868d-75e3-97a4-2d641876460a` | Two assistant entries recorded ECONNREFUSED on 127.0.0.1:8000 before any factory tool ran. No factory trace exists for this kickoff. |
| 18:14 | Session `01a2623b-aa2d-75e3-97a4-2d663bdc9e1a`, plan trace `a5651a88-5cb5-4ef3-b4f6-78729ca00dad` | The coordinator supplied the correct project and board goal. The planner read the old diagram brief and the existing diagram, then returned a task titled “Create docs/ workflow diagram” whose constraints excluded the board. Its first recipe named a missing Mermaid verifier. |
| 18:15 | Status trace `2e3e9f63-7aec-462a-8cb5-ffbfaf5b997b` | The coordinator used the turn label T4 as a task ID. The lookup failed. It then made four trace inspections, including two identical turn reads, before reporting the failed save. |

The planner used four admitted requests, peaked at 14,339 of 24,576 bytes and used 1,180 of 2,048 output tokens. The worker finished generating JSON. The parent failed while validating the plan. A direct database read found only the accepted diagram task and zero calibration tasks. No board task, slices, tester receipt or implementation came from these sessions.

```mermaid
flowchart LR
  goal(("Board kickoff")) --> reachable{"oMLX reachable?"}
  reachable -->|First session: refused| unavailable(("Connection refused"))
  reachable -->|Second session: yes| explore["Read backlog and workspace"]
  explore --> draft["Draft the completed diagram again"]
  draft --> gate{"Verifier exists?"}
  gate -->|Observed: missing| rollback["Reject plan before save"]
  rollback --> lookup["Look up T4 and inspect traces"]
  lookup --> failed(("Board plan missing"))
  gate -->|If valid: other checks pass| saved(("Plan saved"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef success fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef failure fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class goal input
  class saved success
  class unavailable,failed failure
```

The reference extension classifies ECONNREFUSED as an unreachable model server. That diagnosis fits the first session. The second session received model output and reached recipe validation. [Reference provider diagnosis](/Users/joseflores/Development/.pi/extensions/subagent/model-error.ts)

## Planner context and scope

The old backlog packet included the title and a file containing past instructions, but omitted the task status. The old brief said to author the diagram first and exclude the board. This is a plausible contributor to the scope error. The run alone cannot establish causation. The planner now receives persisted status in both the index and the detail file. Its instructions give the current request precedence when choosing the deliverable. The reference plan gate compares proposed work against explicit deliverables and workspace facts. Apply that principle in the board evaluation by checking the proposed artifact and all three behavioral criteria. [Reference plan gate](/Users/joseflores/Development/.pi/extensions/subagent/plan-gate.ts) · [Planner packet](../../runtime/pi/plan.ts)

```mermaid
flowchart LR
  inputs(("Board goal and saved backlog")) --> pack["Include task ID, title and status"]
  pack --> plan["Plan the current deliverable"]
  plan --> covers{"Board scope and three criteria covered?"}
  covers -->|Yes| good(("Board plan candidate"))
  covers -->|No| bad(("Scope mismatch in evaluation"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef success fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef failure fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class inputs input
  class good success
  class bad failure
```

## Verification needed for delivery

The checked-in owner verifier parses docs/workflow.md. The board requires behavioral checks for project isolation, Review versus Done after acceptance, and visibility of blocked slices. Adding a Mermaid alias would still let the wrong deliverable through. The planner now asks for the missing verification when the available checks cannot exercise a required behavior. The proposed delivery change is an owner-provided board verifier using disposable SQLite data and the same board interface the user will exercise. The reference uses the execution tool's own validator while checking a plan. Keep the existing recipe policy and use the board verifier's real path when it exists. [Reference check validation](/Users/joseflores/Development/.pi/extensions/subagent/plan-gate.ts) · [Local recipe policy](../../runtime/pi/check-policy.mjs)

```mermaid
flowchart LR
  cases(("Three board cases")) --> fixture["Seed two projects and distinct task and slice states"]
  fixture --> verify["Exercise the board against the fixture"]
  verify --> pass{"All three behaviors correct?"}
  pass -->|Yes| receipt(("Passing tester receipt"))
  pass -->|No| defect(("Failing case for builder"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef success fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef failure fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class cases input
  class receipt success
  class defect failure
```

## Coordinator handoff

The model-facing failure now explicitly reports that this call saved zero tasks. The worker turn history remains available in the expanded terminal panel. The reference response gate checks the worker reply before the parent treats it as a handoff. Here the authoritative result is the parent transaction. [Reference response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts) · [Local Pi extension](../../.pi/extensions/delegate.ts)

```mermaid
flowchart LR
  result(("Planner result")) --> gate{"Task transaction committed?"}
  gate -->|Yes| ids["Return persisted task and slice IDs"]
  ids --> ready(("Brief ready for user review"))
  gate -->|Validation failed| explain["Return reason and trace ID"]
  explain --> failed(("No tasks saved by this call"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef success fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef failure fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class result input
  class ready success
  class failed failure
```

## Replay and live verification

Replaying the saved planner JSON through checkRecipe reproduced ENOENT for the exact path .pi/checks/mermaid.mjs. This was a deterministic recipe replay. The interactive fixture covers persisted task statuses in the planner packet and a failed call with zero saved tasks while preserving turn details in the terminal.

A fresh live board kickoff still needs to demonstrate correct scope and either a valid behavioral verifier or a precise clarification. Once a valid plan exists, user approval precedes slice execution. The board verifier and a live tester receipt are outstanding.
