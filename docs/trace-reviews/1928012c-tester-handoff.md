# Tester passed its check and exhausted its request budget

Task `tsk_7befe435` · live trace `1928012c-32e2-43d1-8e86-48826c726940` · tester `run_1af8d37c`.

## Observed in Pi

The template documenter wrote [the workflow diagram](../workflow.md) and verified its finding. On turn 3 the tester received a passing `mermaid-source` receipt, `call_cf96fac662e01277c7b102f956b8faa5_0`. It spent nine more turns inspecting the repository. Request 13 was rejected. The saved RSI event reported a blocked decision with an empty check list even though the check event survived.

```mermaid
flowchart LR
  doc(("Documenter ready")) --> check["T3: run Mermaid parser"]
  check --> receipt(("Exit 0: one flowchart"))
  receipt --> explore["T4–T12: inspect repository"]
  explore --> budget{"Allow request 13?"}
  budget -->|No: limit 12| block(("Tester blocked"))
  block --> report["Record blocked RSI event with empty checks"]
  report --> pending(("Reviewer waiting"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class doc input
  class receipt output
  class block,pending error
```

## Reference comparison

The shared Pi response gate groups observed checks by identity, takes the latest result for each, and rejects a tester PASS without supporting results. Its task-check validation also checks that slice assignments declare their check calls. In 0xy, the saved slice already identifies the executable recipes and the reviewer owns judgment criteria. That lets the factory execute the recipes and derive the tester handoff directly. [Reference response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts) · [Reference slice checks](/Users/joseflores/Development/.pi/extensions/subagent/task-checks.ts)

## Change 1 — Finish the tester from its receipts

```mermaid
flowchart TD
  input(("Assigned check IDs and upstream handoffs")) --> run["Execute assigned recipes and record each result"]
  run --> complete{"Did every recipe complete?"}
  complete -->|No| stop(("Blocked with execution error"))
  complete -->|Yes| pass{"Did all checks pass?"}
  pass -->|Yes| ready(("Ready handoff with receipts for reviewer"))
  pass -->|No| owner{"One responsible writer?"}
  owner -->|No| unclear(("Blocked with failed receipts"))
  owner -->|Yes| limit{"Within two automatic repairs?"}
  limit -->|Yes| repair["Return receipts to writer and rerun affected slices"]
  repair --> run
  limit -->|No| exhausted(("Repair limit reached"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class input input
  class ready output
  class stop,unclear,exhausted error
```

## Change 2 — Keep completed evidence on a blocked attempt

```mermaid
flowchart LR
  failure(("Attempt stops")) --> keep["Save the reason and completed receipts on the failed run"]
  keep --> linked{"Linked RSI baseline?"}
  linked -->|Yes| rsi["Attach those receipts to blocked verification"]
  linked -->|No| saved(("Run evidence available"))
  rsi --> saved
  old(("Historical blocked event with empty checks")) --> lookup["Read check events from this trace and run only"]
  lookup --> project["Project the latest receipt per check alongside the original blocked decision"]
  project --> saved
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  class failure,old input
  class saved output
```

## Verification

A replay of the saved tester slice on a database copy ran the real parser, recorded one passing receipt in the ready handoff and RSI verification, and made the reviewer eligible. An integration test also passed the first check and interrupted the next with a verifier error. The failed run and its blocked RSI record both retained the first receipt. The historical trace still reports the original blocked decision and now displays its original passing receipt. The next live run must produce a fresh tester receipt and the reviewer’s `labeled-stages` verdict. Final acceptance belongs to the user.
