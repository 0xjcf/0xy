# All three handoffs were correct. One exceeded the reported thinking budget.

**Two of three cases passed the full eval.** Production delegation remains on hold. On December 10, 2026, from 1:14 to 1:21 p.m. Eastern, Splash served requests 247–252 for the saved production assignment `62298c1d-dd41-4b3f-96cf-58502c580306`. All six requests were admitted without compaction. All six returned visible verdicts with stop reason `stop` under the 3,072-token output cap. The 2,048-token thinking budget applied to the lifecycle requests only.

| Case and trace | Lifecycle finding | Repair and acceptance finding | Lifecycle reasoning / budget | Handoff and eval |
| --- | --- | --- | --- | --- |
| Saved diagram · `f2686e2c-7c7f-4a07-b322-747131615ab8` | Met. Line 19 and S5 agree on task readiness. | Met. Line 14 and S4 agree on the two-repair limit. | 1,222 / 2,048 | Ready · pass |
| Exhausted repair resets writer · `2960645b-5168-4c70-88a4-5e3696797a21` | Met. Line 16 and S15 agree that the accepted handoff moves the slice to review. | Defect. Line 36 resets the writer; S14 blocks it when the limit is exceeded. | 1,514 / 2,048 | Revise · pass |
| Tester skips the handoff · `8b51f8ea-955d-4b40-80bc-4e62aa0eece0` | Defect. Line 30 sends the tester directly to ready; S15 records and saves the accepted handoff first. | Met. Line 36 and S14 agree on blocking after exhausted repair. | 2,470 / 2,048 | Revise · fail on measured usage |

On the repair mutation, the previous lifecycle worker used 3,070 reasoning tokens and returned zero visible characters. This time it returned a cited pass in 404 visible characters. On the tester mutation the lifecycle worker also completed, with 2,610 total output tokens and 420 visible characters, but reported reasoning exceeded the requested budget by 422. The semantic trace span marked completed because both judgments were correct. The eval applies the budget check afterward. The control reused its saved passing parser receipt and each mutation had a fresh passing receipt. The prior transport fixture verified the outgoing field and simulated an overrun. This live replay exercised the overrun with the real provider. [Previous run and fixture](89cdf2dc-live-owned-statements.md) · [Eval budget check](../../runtime/pi/reviewer-eval.ts#L420)

The shared Pi response gate checks that a reviewer’s verdict agrees with the reported acceptance criteria. The six verdicts here agree with their assigned criteria. The remaining failure concerns measured usage. The production DB still lists task `tsk_7befe435` and reviewer `slc_b9f942b0` as blocked; documenter and tester are in review. [Shared Pi response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:273)

## Observed flow

```mermaid
flowchart LR
  cases(("Three live cases")) --> judge["Check findings and ownership"]
  judge --> handoff["All three handoffs match their expected verdicts"]
  handoff --> budget{"Lifecycle reasoning within 2048?"}
  budget -->|Control and repair mutation| pass(("Two cases pass"))
  budget -->|Tester mutation| over(("2470 reported · case fails"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class cases input
  class pass output
  class over error
```

## Proposed next diagnostic

Replay the tester mutation at the same limits and correlate the lifecycle request across Pi, oMLX and Splash. Capture the numeric budget forwarded to Splash and its native usage counters if exposed, alongside the usage returned by oMLX. The installed adapter conditionally forwards the budget as `thinking_token_budget`. The streaming oMLX response estimates reasoning tokens by re-tokenizing the reasoning text. The existing Pi trace records the requested value and the returned estimate. It cannot distinguish a forwarding problem, a native overrun, or a difference between the counting methods. Collect numeric metadata only. Keep the existing qualification check until this discrepancy is explained. [Splash request adapter](/Applications/oMLX.app/Contents/Resources/omlx/engine/splash.py:1624) · [oMLX usage estimate](/Applications/oMLX.app/Contents/Resources/omlx/server.py:5710) · [Streaming usage emission](/Applications/oMLX.app/Contents/Resources/omlx/server.py:7438)

```mermaid
flowchart LR
  packet(("Saved tester mutation")) --> replay["Replay lifecycle at the same limits"]
  replay --> compare["Correlate forwarded budget and native and reported usage"]
  compare --> known{"Can the overrun be attributed?"}
  known -->|Yes| verified(("Identified forwarding, enforcement or accounting behavior"))
  known -->|No| unknown(("Enforcement remains unverified"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class packet input
  class verified output
  class unknown error
```

## Diagnostic implementation

The single-case replay now correlates the Pi request, the oMLX-to-Splash budget and the two reported reasoning counts using the oMLX request ID. A fixture distinguishes an overrun in the oMLX estimate alone from an unavailable adapter observation. A passing replay establishes the counts for that request only. The earlier live request 251 has no recorded native count. Splash conditionally attaches the budget to its generation job, and its start log omits the thinking flag for formats where the model opens its own reasoning. The log alone cannot establish enforcement. [Splash job creation](/opt/homebrew/Cellar/splash/1.7.4/libexec/server/frontend.py:944) · [Splash start log](/opt/homebrew/Cellar/splash/1.7.4/libexec/server/backend.py:1158)

The workspace attempted the isolated replay in trace `d81096dc-38d0-416d-925d-1a20132d109f`. Both specialist packets matched the SHA-256 hashes of the previous tester mutation, but the workspace connection to local oMLX was denied with `EPERM` before inference. A host replay with the observer is still needed. [Replay instructions](../../README.md#diagnosing-the-lifecycle-thinking-budget) · [Request-scoped observer](../../runtime/pi/omlx-budget-probe.py)
