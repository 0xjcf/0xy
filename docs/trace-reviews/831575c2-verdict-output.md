# Reviewer exhausted its output allowance in the verdict turn

Reviewer trace `831575c2-a9ad-4207-863f-9f9175f0d764`, run `run_0cbd2ad5`, task `tsk_7befe435`. This run has a different parent Pi session from the [previous reviewer attempts](d083bd32-reviewer.md). The documenter and tester slices are in review. The reviewer and task are blocked.

## Observed in the live run

The reviewer received a fresh session with the workflow-review system prompt, Inkling-2-Mini-4bit on oMLX/Splash, and zero tools. The request contained the complete 42-line diagram, 23 reference excerpts, two assigned criteria and the passing tester receipt from `run_b059fcda` (`ba29f893-1d8b-48d0-87c6-e8b69720db1b`). The blocked tester run `run_1af8d37c` cited in the terminal response was an earlier attempt. The reviewer had the newer receipt available. There is no verdict showing how it evaluated that evidence.

The request used 13,946 of 24,576 permitted bytes, with zero excerpts shortened at request admission. The provider reported 4,627 input tokens in a 64,000-token window. Splash request 201 logged effort none. oMLX recorded a 59.69-second generation, 1,536 requested and generated tokens and a length stop. Pi attributed 1,534 output tokens to reasoning and recorded zero answer characters. The 120-second timeout did not fire. The raw RSI verification event recorded a blocked decision with an empty list of locally executed checks. [Splash request log](/Users/joseflores/.omlx/logs/splash/omlx--Inkling-2-Mini-4bit-8bf38f70.log:2003) · [oMLX completion log](/Users/joseflores/.omlx/logs/server.log:8545)

```mermaid
flowchart LR
  packet(("Diagram, references and tester receipt")) --> worker["One tool-free reviewer request"]
  worker --> output{"Visible verdict before output cap?"}
  output -->|No, length stop| fail(("Blocked with no findings"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class fail error
```

The earlier database-copy replay tested the Pi CLI, receipt wiring and validation using simulated generation. Its successful handoff cannot establish live Inkling behavior. A previous documenter draft also recorded a length stop with 1,022 of 1,024 output tokens attributed to reasoning (trace `2ac37f8b-16f2-40f9-bf3f-6361d0a1d93b`). The shared symptom warrants a provider-level test reusable across roles.

## Proposal 1 — Isolate the generation failure

Use the same model, schema, system prompt, tool set and output cap as the reviewer. Send a minimal, answerable case on the live Pi → oMLX → Splash path. Compare a captured provider request directly against oMLX if Pi and server results disagree. Inspect the finish reason, answer character count and aggregated reasoning/answer usage. If the small case succeeds, compare it with the saved evidence packet under identical settings. Repeat before attributing the result to packet size. Use separate eval traces and a disposable task. The current evidence establishes that Splash received the effort setting. Its log does not establish why the model or stream produced no visible verdict.

```mermaid
flowchart LR
  probe(("Minimal cited review")) --> run["Run the verdict through the live stack"]
  run --> valid{"Valid cited answer?"}
  valid -->|Yes| compare["Repeat with the saved packet under identical settings"]
  valid -->|No| isolate["Compare raw response channel counts with Pi usage"]
  compare --> evidence(("Measured effect of packet contents"))
  isolate --> diagnosis(("Located generation or reporting discrepancy"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  class probe input
  class evidence,diagnosis output
```

## Proposal 2 — Pack evidence around the judgment

Resolve executable checks from their saved receipts in code. Give the reviewer the complete artifact and group the minimum authoritative references by the question they answer, including shape conventions, lifecycle, repair and final acceptance. Keep source IDs resolvable to file ranges. Ask for the semantic decision, its supporting citations and any specific missing evidence. Evaluate the compact packet against cases with both a correct diagram and a parser-valid diagram with a wrong transition. The success condition is a correct, cited verdict for each within the existing budgets.

```mermaid
flowchart LR
  inputs(("Brief, diagram, references and tester receipt")) --> pack["Resolve syntax and group references by criterion"]
  pack --> judge["Judge labeled stages and cite the diagram and source"]
  judge --> enough{"Evidence sufficient?"}
  enough -->|Yes| verdict(("Supported finding or concrete defect"))
  enough -->|No| missing(("Missing fact identified"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class inputs input
  class verdict output
  class missing error
```

## Proposal 3 — Report evidence supplied and findings returned

The shared Pi extension snapshots the agent file, tool allowlist, model, thinking level applied at launch and selected oMLX settings. Borrow that run-scoped reporting approach. In 0xy the base trace already stores the reviewer prompt, model, allowed tools and assignment. Surface the input receipt with its originating run, source count, phase-specific settings, and returned findings in the coordinator report. Pair requested settings with provider observations where available. A failed generation should still report which receipt and artifact were supplied, alongside zero answer characters and the finish reason. [Reference snapshot](/Users/joseflores/Development/.pi/extensions/subagent/config-snapshot.ts:42) · [Reference dispatch](/Users/joseflores/Development/.pi/extensions/subagent/index.ts:1183) · [Current task run report](../../runtime/pi/inspect.ts)

```mermaid
flowchart LR
  trace(("Current reviewer trace")) --> link["Link supplied sources and receipt to the originating run"]
  link --> result{"Reviewer returned findings?"}
  result -->|Yes| report(("Findings with citations"))
  result -->|No| blocked(("Supplied evidence and exact failure"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class trace input
  class report output
  class blocked error
```

The three proposals await implementation or live evaluation. This review made no task-state or runtime changes.
