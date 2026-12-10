# The explicit lifecycle prefix qualified on all three cases

Live comparison `3afb06fd-6a23-4212-8c17-b0e524d0ad8e` replayed baseline `62298c1d-dd41-4b3f-96cf-58502c580306` on Inkling-2-Mini-4bit. The six persisted grades and matched inputs satisfy the suite’s qualification rule. Both arms returned all three expected combined verdicts. The candidate passed all three budget checks. Stock passed one.

| Case | Arm | Eval trace | Native lifecycle reasoning | Combined verdict | Grade |
| --- | --- | --- | ---: | --- | --- |
| Saved diagram | Stock | `b41e5a89-6e0b-4919-bb29-32c78a2ee61c` | 1,600 | Ready | Pass |
| Saved diagram | Explicit | `f0ccc995-8032-44c4-8f3b-1a1e18b601f0` | 2,048 | Ready | Pass |
| Wrong repair destination | Stock | `30bd3a5f-1847-4166-bcfe-63796e70c6be` | 2,196 | Revise | Fail, 148 over budget |
| Wrong repair destination | Explicit | `1d4e203c-6fd2-4ddd-85d6-90d4fac20158` | 1,867 | Revise | Pass |
| Tester bypasses handoff | Stock | `a70fe539-59c0-4c50-9d21-d64bdbac933e` | 2,732 | Revise | Fail, 684 over budget |
| Tester bypasses handoff | Explicit | `632020f6-089c-4e20-8117-bb905daf791f` | 1,888 | Revise | Pass |

## Observed on the live server

The 12 requests had distinct IDs, were admitted without compaction and stopped normally. Within each pair the specialists had identical saved evidence packets, system prompts, model, engine, tool permissions and 3,072-token output caps. All six arms recorded `treatmentVerified=true`. Both lifecycle arms requested 2,048 reasoning tokens. Only the candidate lifecycle jobs recorded `inkling-explicit`, opened thinking and carried 2,048 into the engine. All six repair jobs recorded `stock` with no separate thinking cap. On the stock control, oMLX counted 1,599 reasoning tokens and Splash counted 1,600. Both values pass.

Both repair reviewers cited diagram line 36 and S14 when the repair-limit branch returned to reset instead of blocked. Both lifecycle reviewers cited line 30 and S15 when the tester bypassed the verdict and went straight to ready. The control reused the saved passing parser receipt from `run_b059fcda`. All four mutated-arm parser checks ran and passed. Semantic review identified the two defects in syntactically valid diagrams.

The shared Pi reviewer gate requires an explicit verdict and rejects approval with unmet criteria. Here the combined reviewer returned `revise` on each mutated diagram, even when the other specialist marked its own criterion met. The eval grades additionally capture whether the lifecycle worker stayed within its requested budget. [Shared Pi response gate](/Users/joseflores/Development/.pi/extensions/subagent/response-gate.ts:273) · [0xy reviewer grading](../../runtime/pi/reviewer-eval.ts)

```mermaid
flowchart LR
  cases(("Three matched cases")) --> run["Run stock and candidate lifecycle reviewers with stock repair"]
  run --> semantic["Check parser receipts and both cited judgments"]
  semantic --> budget{"Lifecycle within 2048 native reasoning tokens?"}
  budget -->|Yes, all three candidates and stock control| pass(("Arm passed"))
  budget -->|No, two stock mutations| fail(("Budget exceeded"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class cases input
  class pass output
  class fail error
```

## Proposed production trial

The offline job-builder replay verified the two-token prefix and serialized engine budget. The isolated live replay verified a usable verdict on one lifecycle request. This comparison adds three live cases with independent repair judgments. The production task is still blocked in the factory database: documenter and tester are in review, reviewer slice `slc_b9f942b0` is blocked. Prefix selection currently enters through review diagnostics. Add an opt-in for a single ordinary reviewer delegation, scoped to its lifecycle specialist. Reuse the saved parser receipt, keep the repair specialist on stock, and record the observed prefix, job and engine budgets, native usage and combined verdict in the production trace. A real-task handoff and user acceptance remain pending. [Prior replay and preflight](2115ef41-live-splash-job.md) · [Isolated live result](36977699-live-inkling-prefix.md) · [Worker request configuration](../../runtime/pi/session.ts)

```mermaid
flowchart LR
  slice(("Saved reviewer slice")) --> trial["Delegate once with the explicit lifecycle prefix"]
  trial --> inspect["Inspect lifecycle job, usage, parser receipt and both judgments"]
  inspect --> verified{"Treatment verified and verdict supported?"}
  verified -->|Yes| handoff(("Verified ready or revise handoff"))
  verified -->|No| failed(("Capture trial failure"))
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class slice input
  class handoff output
  class failed error
```

The ordinary `delegate_slice` tool now accepts the one-call `lifecyclePrefixTrial` option. A rehearsal against disposable copies of the saved task used the real Pi delegation and router with simulated model responses. It reused tester receipt `run_b059fcda`, dispatched only the two reviewer specialists and recorded a ready handoff when both observations verified. A missing lifecycle job observation and an over-budget reported count each produced a blocked handoff. The live production trial is pending. [Production trial instructions](../../README.md#reviewing-pi-runs-in-the-terminal)
