# Live reviewer caught the wrong repair edge and exhausted its budget on the control

On December 10 from 09:34 to 09:37 Eastern, two fresh, tool-free Pi reviewer workers replayed the evidence from production delegation `62298c1d-dd41-4b3f-96cf-58502c580306`. Both reached local oMLX/Splash. Each saved its trace in its own disposable SQLite database. The project’s saved interactive transcript still ends with the earlier delegation. These two worker IDs establish fresh executions; the persisted traces do not identify the new interactive parent.

| Live measurement | Saved diagram (control) | Altered repair edge |
| --- | --- | --- |
| Trace | `5581d76e-3b02-44a4-a556-a96fbb03c6cc` | `4a00e099-6898-4985-bff4-7e36eb737611` |
| Pi worker | `01a26060-c1d2-743a-bd52-86416af02ecb` | `01a26062-7582-777c-8594-928fad15f4b5` |
| Splash request | 219 | 220 |
| Admitted bytes / input tokens | 12,578 / 4,087 | 12,576 / 4,086 |
| Output tokens (reasoning included) | 3,072 (3,070 reasoning) | 1,794 (1,618 reasoning) |
| Visible answer / provider time | 0 characters / 110.52 s | 467 characters / 73.35 s |
| Stop / verdict | length / none | stop / revise |

The control artifact matches the current workspace file byte for byte. Both model prompts used the same system instructions and 24 excerpts. Comparing their user prompts shows exactly one change, the destination of the “Limit exceeded” edge. Both requests were admitted without shortening. Splash logged effort none for both, and oMLX confirmed the requested and effective 3,072-token cap. On the control the provider returned a length stop before the 120-second worker timeout. There was no answer to validate and no diagram finding on that run.

The altered diagram passed the real Mermaid parser. The reviewer identified the exact edge from `n_repair` to `n_reset` and cited S1 (artifact), S5 (two-repair limit), S11 (writer transitions to blocked) and S13 (router exits on exhaustion). The handoff carried the parser receipt from tool call `ae297dfc-a31e-4932-8399-8e5ca3c43d9f` and named writer `run_dd51b323`. This verifies both the receipt change and a supported semantic revision with live inference. The saved diagram routes that edge to `n_blocked`. [Workspace diagram](../workflow.md) · [Router](../../runtime/pi/route.ts#L222) · [Prior replay](180bed55-reviewer-replay.md)

```mermaid
flowchart LR
  packet(("Saved reviewer packet")) --> run["Run the live pair at 3072 tokens"]
  run --> variant{"Where does the exhausted repair go?"}
  variant -->|Blocked, saved diagram| control["Generate control verdict"]
  control --> length(("Length stop with zero answer characters"))
  variant -->|Back to writer, altered diagram| altered["Verify parser receipt and review transition"]
  altered --> revise(("Cited revision on the altered edge"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class revise output
  class length error
```

**Production state.** SQLite still shows task `tsk_7befe435` blocked. The documenter and tester are in review. The reviewer is blocked from the earlier production delegation. The paired eval dispatched no production repairs.

## Proposed experiment

The shared Pi response gate validates executable claims from recorded runs, requires an explicit reviewer verdict and rejects approval with an unmet criterion. Keep those boundaries in 0xy. A passing parser and an empty reviewer answer cannot establish readiness. [Shared response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:225)

Test a smaller evidence packet on both diagrams. Keep the complete diagram, the assigned criterion, user acceptance policy, and source statements that establish planning, dispatch, review, repair and terminal states. Remove redundant declarations and unrelated recovery excerpts. Keep the system prompt, model, 3,072-token cap and timeout fixed. Repeat both cases to measure whether the control reliably produces a supported ready handoff and the altered case still produces a cited revision. This pair establishes output exhaustion on one control run; it does not establish which excerpts caused it. [Evidence selection](../../runtime/pi/workflow-review.mjs#L59)

```mermaid
flowchart LR
  cases(("Saved and altered diagrams")) --> select["Select evidence for each part of the criterion"]
  select --> repeatPair["Repeat the live pair at the same cap"]
  repeatPair --> valid{"Supported ready control and cited repair defect across repeats?"}
  valid -->|Yes| next(("Production reviewer retry warranted"))
  valid -->|No| record(("Record failing case and stop reason"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class cases input
  class next output
  class record error
```
