# Reviewer finished at 3,072 tokens and failed citation validation

Live oMLX replay `180bed55-57a6-4f13-9de6-b93dfe45ffb6` ran on December 9 at 10:04 p.m. Eastern. It replayed the last production delegation, `62298c1d-dd41-4b3f-96cf-58502c580306`, in an isolated database. Both runs used the same saved user packet and system prompt hashes, with 24 excerpts, one upstream parser receipt and a tool-free verdict turn. [Previous review](62298c1d-reviewer-retry.md)

| Evidence | Production delegation | Live replay |
| --- | ---: | ---: |
| Admitted request bytes | 13,946 | 14,004 |
| Output cap | 1,536 | 3,072 |
| Output tokens, including reasoning | 1,536 | 1,982 |
| Reasoning tokens | 1,534 | 1,716 |
| Visible answer characters | 0 | 709 |
| Stop reason | length | stop |

Splash request 218 used Inkling-2-Mini-4bit with effort none. oMLX recorded both requested and effective caps of 3,072, 4,662 input tokens including 224 cached, and completion in 75 seconds. The replay used 1,090 fewer output tokens than its cap. The worker returned parseable JSON with two findings.

**Parser finding.** The model correctly named tester run `run_b059fcda` and its passing result in prose. Its structured sources contained only `S1`, the diagram. The gate requires `mermaid-source`, which resolves to the tester receipt with exit code 0 and tool call `ba29f893-1d8b-48d0-87c6-e8b69720db1b`. The saved error “Missing passing receipt for mermaid-source” therefore describes a citation failure even though the receipt was supplied. The earlier minimal live eval also made this citation error. [Minimal eval](d2c76e11-live-reviewer.md) · [Handoff validation](../../runtime/pi/workflow-review.mjs)

**Diagram finding.** The model reported a defect on two unlabeled incoming arrows, from the run to role selection and from the saved handoff to the pending-slices decision. Both arrows exist. Both decisions have labeled outgoing branches. The assignment mentions labeled transitions, but the acceptance criterion calls for labeled inputs, outputs, tasks and decisions and traceable lifecycle transitions. The finding identifies no ambiguous outcome or incorrect transition. Its detail ends mid-list at exactly 300 characters. Running this single saved finding through the current validator in isolation returned `revise` for writer `run_dd51b323` with nine citations. This diagnostic shows that a mechanically valid citation can still trigger an unsupported repair. [Diagram](../workflow.md) · [Review contract](../../agents/templates/workflow-review.md)

```mermaid
flowchart LR
  input(("Saved packet and passing tester receipt")) --> run["Replay reviewer with 3072 output tokens"]
  run --> answer["Return two JSON findings"]
  answer --> cited{"Parser finding cites receipt ID?"}
  cited -->|No, cites diagram| failed(("Replay failed before handoff"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class input input
  class failed error
```

**Production state.** The replay saved no production handoff and dispatched no repair. SQLite still shows task `tsk_7befe435` blocked, documenter and tester in review, and reviewer `slc_b9f942b0` blocked. Final acceptance remains with the user.

## Proposed change and verification

The shared Pi extension checks a tester's PASS against observed check runs and checks a reviewer's approval against unmet criteria. Apply that division here. Have the runtime resolve the executable finding from the assigned check and its matching upstream tester receipt, preserving the run and tool-call IDs. Give the reviewer the artifact, the semantic criterion and its references. Require a defect to identify the violated criterion and the specific transition or outcome affected. Preserve the raw finding in diagnostics when validation fails. [Shared response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:225)

```mermaid
flowchart LR
  packet(("Saved assignment and tester evidence")) --> receipt{"Matching passing receipt?"}
  receipt -->|Missing or failed| blocked(("Report executable check evidence"))
  receipt -->|Yes| attach["Attach original receipt in code"]
  attach --> judge["Review lifecycle against the saved criterion"]
  judge --> result{"Semantic finding supported?"}
  result -->|Criterion met| ready(("Ready for human review"))
  result -->|Specific violation| revise(("Return cited defect to writer"))
  result -->|Insufficient evidence| gap(("Report missing evidence"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class ready output
  class blocked,revise,gap error
```

Verify on isolated copies at the same 3,072-token cap. Use the saved diagram as a control and a parser-valid copy that routes exhausted repairs back to the writer instead of the blocked outcome. Require a supported judgment on the control and a cited repair-limit defect on the altered copy. Also remove the tester receipt in a fixture and verify that a parser pass cannot be issued. A production reviewer handoff remains pending.

## Handoff change and verification

The runtime now attaches executable findings from upstream tester receipts and sends only semantic checks, scope, constraints and sources to the reviewer. A defect requires a quoted diagram line and citations to the complete artifact and a reference. The rejected or accepted model answer is retained in the verdict turn. The reviewer budget remains 3,072 tokens.

Using the saved production packet with simulated provider responses, control trace `64ba50a2-17e4-4d69-bf87-cd1e5ddc17a3` returned ready and preserved the original tester citation. Altered trace `f45a44cd-4f9a-4229-baea-d34da84a6494` returned revise and identified the exhausted-repair edge leading back to the writer. The real Mermaid verifier passed the altered diagram. Missing, failed and mismatched receipts are covered by deterministic regression tests.

Live attempts `92819c5c-698e-40b0-9f58-e9fbc49e286d` and `fe67813f-9dbf-424d-a8ad-bf1bb76e477b` ended before inference because the workspace connection to local oMLX returned EPERM. Run the paired replay from the host to measure Inkling's actual verdicts before delegating the production reviewer. [Replay command](../../README.md#measuring-runs)
