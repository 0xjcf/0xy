# 0xy local agent runtime

The factory sends chat completions to oMLX at `http://127.0.0.1:8000` with model ID `Inkling-2-Mini-4bit`. oMLX starts Splash for a model configured with the Splash external engine and manages its worker port. On this Mac, the model and its Inkling-2-Mini-DFlash2 drafter are installed under `~/.omlx/models`. [oMLX Splash setup](https://github.com/jundot/omlx/blob/main/docs/Splash.md)

Start the oMLX app, then run the following from the repo with Node 22 and pnpm.

```sh
pnpm install --frozen-lockfile
pnpm orchestrator init
pnpm eval:local
pnpm orchestrator trace
```

Pi reads the configured `omlx` provider and Inkling model from `~/.pi/agent/models.json` (or `PI_CODING_AGENT_DIR`). Install Pi 1.8.0 or a compatible CLI on PATH. Each invocation gets a temporary profile containing the selected local model.

For direct model calls, the default loopback connection reads the oMLX API key from the app's settings. Set `OMLX_BASE_URL` (server origin) and `OMLX_API_KEY` for another installation. Use `FACTORY_MODEL` to override the served model ID. Set `FACTORY_PROVIDER=mock` for offline workflow development. The local eval command explicitly selects oMLX.

## Project checks

Run `pnpm install --frozen-lockfile` to install the pinned tools, then `pnpm check` to run Biome lint, strict TypeScript checks, and the tests. Use `pnpm lint:fix` for safe automatic lint fixes. Biome covers the test fixtures and the interactive Pi extension. TypeScript checks the application, database, agent runtimes, Pi extension and JavaScript budget hook.

## Editing agent prompts

Each `agents/<role>/system-prompt.md` has four sections. **Role** defines ownership, **Assignment** binds the run context and tools, **Procedure** describes the evidence or work the role produces, and **Output** selects the response format. Edit the role file to change its responsibilities. Edit the Markdown files in `agents/templates/` to change the project plan, stored task brief, slice context, or worker handoff. Keep changes to machine-readable output fields in sync with the corresponding parser.

Use `{{name}}` for a required value. The renderer substitutes strings and numbers once, preserves literal braces in supplied values, and reports missing slots before model dispatch. The task and project packets carry the goal, brief, assignments, handoffs and feedback as user input. The traces capture the rendered system prompt and the planner’s final answer prompt from `agents/templates/plan-final.md`.

<!-- Prompt slots supplied by runtime/prompts.ts, runtime/pi/plan.ts and runtime/pi/session.ts -->

| Available in | Slots |
| --- | --- |
| Factory agent calls | `{{role}}`, `{{scope}}`, `{{tools}}`, `{{output_contract}}`, `{{provider}}`, `{{model}}` |
| Pi planning and worker sessions | `{{instance_id}}` |
| Pi project planner | `{{project_id}}` |
| Pi slice worker | `{{task_id}}`, `{{slice_id}}`, `{{slice_title}}`, `{{max_summary_chars}}`, `{{revision_rule}}` |
| Structured brief | `{{outcome}}`, `{{current_state}}`, `{{scope}}`, `{{constraints}}` |
| Stored task brief template | `{{brief}}`, `{{acceptance_checks}}` |

Direct `runAgent` callers can bind additional slots. For example, use `systemPrompt: 'Review the supplied change for {{audience}}.'` with `promptValues: { audience: 'API maintainers' }`. A custom system prompt supplied without `promptValues` is literal text. Raw Markdown passed directly to the Pi CLI bypasses the factory renderer. The orchestrator CLI routes in TypeScript; the orchestrator role template is available for explicit model calls.

## Budgets

Each local agent invocation sends a maximum output token count and enforces a wall-clock timeout. These starting values can be tuned from the traces.

| Agent | Output tokens | Timeout |
| --- | ---: | ---: |
| Planner | 2,048 | 180 s |
| Builder | 4,096 | 300 s |
| Tester | 1,536 | 120 s |
| Reviewer | 3,072 | 120 s |
| Documenter | 1,024 | 90 s |
| Orchestrator | 1,024 | 90 s |

The orchestrator CLI routes slices in code and consumes no model tokens of its own. Its budget applies to a direct orchestrator model invocation. Set a role override such as `FACTORY_BUILDER_MAX_TOKENS=3072` or `FACTORY_TESTER_TIMEOUT_MS=90000`. `FACTORY_TIMEOUT_MS` sets the fallback timeout for all roles.

## Projects, tasks and slice agents

The project owns the workspace. The planner takes the project goal and creates tasks, writes their briefs, and assigns focused slices to builder, tester, reviewer or documenter agents. The full task brief stays in SQLite. A planned worker gets its own deliverable, scope, constraints, starting files and assigned criteria. Testers get the executable checks, and reviewers and documenters get relevant upstream check receipts. Successful edit and write calls supply changed paths and producing run IDs. Legacy slices with no stored assignments use the original brief. It gives the intended outcome, scope, constraints and acceptance checks. Each slice names the checks it owns by task-local ID and can point its worker to up to three existing workspace files via `readFirst`. The planner assigns a supported verification recipe to each tester check. Each executable criterion needs a tester downstream of all writers assigned that criterion. Criteria for human or reviewer judgment can omit the command. The factory validates the graph and starting paths before saving the plan.

New projects default to the directory where they were created. Projects created before workspace tracking use the routing process's working directory. Each attempt gets a fresh Pi process, in-memory session, role prompt specialized to its slice, role tool list, and full per-invocation budget. All workers use Inkling-2-Mini-4bit. Slices share the project files. They exchange explicit summaries through SQLite.

```mermaid
flowchart TD
  P(("Inventory project goal")) --> Plan["Planner writes tasks, briefs and slice assignments"]
  Plan --> T["Import inventory task and brief"]
  T --> A["Parse CSV · builder instance A"]
  T --> B["Detect duplicates · builder instance B"]
  B --> C["Verify duplicates · tester instance C"]
  C --> D{"Tester handoff?"}
  D -->|Ready| R(("Ready for review"))
  D -->|Revise| L{"Repairs remaining?"}
  L -->|Yes| B
  L -->|No| E(("Blocked"))
  D -->|Blocked| E
  classDef input fill:#DBEAFE,stroke:#1D4ED8,color:#172554
  classDef output fill:#DCFCE7,stroke:#15803D,color:#14532D
  classDef error fill:#FEE2E2,stroke:#B91C1C,color:#7F1D1D
  class P input
  class R output
  class E error
```

`pnpm orchestrator route <taskId>` dispatches eligible slices serially. `pnpm orchestrator run-slice <sliceId>` targets one eligible slice. An explicit rerun invalidates dependent handoffs. A task with independent slices needs no dependency edges. Pre-existing slices retain their assignments and have no edges by default. Set `FACTORY_EXECUTOR=direct` to use the earlier independent text-call workflow. Selecting another provider also defaults to that workflow.

The Pi handoff carries the producing slice ID, run ID, role, a summary of up to 800 characters, and the observed results of named checks. Each downstream session receives its direct inputs and writer run IDs for feedback. Tester and reviewer findings can request two automatic repairs per builder or documenter slice. Each repair reruns the responsible writer and invalidates its descendants. After exhaustion, inspect the finding and use `run-slice` on the blocked writer to explicitly retry. Successful slices reach review. Final acceptance belongs to the project workflow.

Pi limits the initial task packet to 8,000 bytes, each serialized model request to 24 KiB, and each session to 12 model requests. Output tokens are charged across turns. Large tool results carry a narrowing hint. Reads keep up to 3 KiB, searches up to 2 KiB, and listings up to 1 KiB.

<!-- Agent tool and path permissions from runtime/pi/roles.ts, runtime/pi/permissions.mjs and .pi/extensions/delegate.ts -->

| Agent | Allowed operations |
| --- | --- |
| Coordinator | Plan a project, dispatch a slice or task, inspect status and traces. General mode also allows workspace inspection. |
| Planner | Read and search the workspace and its temporary planning packet. Return briefs and slices for the factory to persist. |
| Builder | Inspect, edit and write project files within the workspace. |
| Tester | Execute only the slice’s assigned check recipes, with zero model requests. |
| Reviewer | Read and search the workspace and evaluate upstream evidence. |
| Documenter | Inspect the workspace. Write Markdown, plain text, reStructuredText or Mermaid in `docs/`, or a top-level README, CHANGELOG or CONTRIBUTING file. |

Workspace inspection uses `read`, `find`, `grep` and `ls`. File tools check the resolved target before execution. Agent writes exclude hidden paths, dependencies, SQLite databases and the factory's own runtime, role definitions and planning store.

A tester check can compare a workspace file exactly with `["file-equals", "label.txt", "published\n"]` or look for literal text with `["file-contains", "docs/workflow.md", "flowchart"]`. For code behavior, the project owner can supply a verifier such as `.pi/checks/duplicate.mjs` and the planner can bind `["node", ".pi/checks/duplicate.mjs"]` to a check ID. The factory launches that file directly with Node's permission flags, workspace read access, an empty environment and a 30-second timeout. These verifiers run trusted project code. File recipes run inside the check tool.

The latest receipt for each assigned ID must pass for a ready handoff. When one upstream writer owns the failed checks, the factory sends the receipts to that writer for repair. If a later check cannot complete, the blocked run retains its completed receipts and the linked RSI verification includes them. Legacy tester slices need named checks with supported recipes before they can run. To migrate an existing command, move its verification logic into an owner-supplied verifier or express the criterion as a file check and update the assignment.

## Delegating from interactive Pi

Start `pi` in this repository and allow the project extensions to load. In an existing session, use `/reload`. Give Pi the outcome you want, for example:

> Plan CSV inventory imports. We need to accept valid rows and report duplicate SKUs. Show me the tasks, each task’s brief and acceptance checks, and the slices assigned to each role.

To retrieve an existing plan in Pi, ask to show the saved brief and slices for its task ID. The coordinator can call `task_status` with the task ID and `includeBrief: true`. This returns the project brief, saved task scope and constraints, check recipes, slice assignments, check IDs, tools, dependencies and revision. A status-only lookup stays compact.

For a correction to an unstarted plan, `amend_task` takes its task ID and reviewed revision. Pi shows the exact brief, check and slice edits for confirmation. The store validates the changes together, preserves task and slice IDs and records the amendment in a trace. An intervening edit or dispatch requires a fresh review. Execution is a separate action.

The workflow diagram verifier at `.pi/checks/workflow-diagram.mjs` uses Mermaid’s parser to check fenced source in `docs/workflow.md`. It runs through the tester’s assigned check. The reviewer compares shape meanings and transitions against the project brief and router, using the tester’s receipt for syntax.

In this project the parent model can call `plan_project`, `delegate_slice`, `run_task`, `task_status`, `amend_task` and `inspect_trace`. In an existing session use `/reload` to load the coordinator. Launch `FACTORY_PI_MODE=general pi` to add read-only workspace inspection. If the coordinator prints a tool call as text, it gets one correction turn to continue the original request with its allowed tools.

The live tool row shows a one-line assignment header followed by the worker’s role and current turn. Tool results use the theme’s success color for `ok` and error color for `failed`, including checks that ran and returned a failing exit code. The footer tracks elapsed time against the timeout. Expand the row with Ctrl+O to see earlier turns, read ranges, search patterns, the model, permitted tools and resource usage. A clarification retry shows when the planner is checking its own question against the project brief. Request size, output tokens and request count appear in the compact view when they reach 85% of their respective limits. On completion the footer clears. Expand a failed tool row to see the worker’s turns, failed tool targets, observed errors and trace ID. The coordinator receives a short error with the final turn. Successful rows retain the task brief, slice assignments, checks and handoff.

Pi calls `plan_project` with the requested deliverable. The planner also receives the original user request when it differs from the coordinator’s goal. The final request places the applicable project decisions and assignment after the exploration evidence. The planner starts with up to ten task IDs and short titles. A temporary index and individual task files let it search the rest of the backlog and read selected full briefs. It reads the workspace as needed, then returns the plan or a clarification question. After three exploration rounds, or when a subsequent request reaches 75% of the 24 KiB cap, the runtime starts a tool-free request constrained by a JSON schema to either a task plan or a clarification question. Each workspace observation is projected as a source and an excerpt. It omits earlier tool-call messages and shortens older observations when needed. Empty backlogs and short project briefs are included directly in the starting packet. The `pi.request` event records the original size, final size and number of shortened results. The planner disables reasoning during structured finalization and reserves up to 512 output tokens for one automatic correction in the same worker. A length stop or malformed plan envelope triggers regeneration from the existing observations. A clarification with a project brief gets one review against that evidence. An unresolved question goes back to the user. The correction shares the original request, output and wall-clock limits. A planning failure includes its trace ID. A repeated planning call in the same user prompt returns the original failure. A new user prompt can start another attempt. The factory saves the planner’s tasks, briefs, slice assignments and dependencies together in SQLite. The result includes project, task, slice and trace IDs.

When you want execution, ask Pi to run a slice from the plan. `delegate_slice` accepts its `sliceId`, dispatches the assigned worker with its slice-specific inputs, and returns its handoff. For example:

> Run the duplicate-detection builder slice from that plan and show me its handoff.

To execute all pending slices of a planned task, ask Pi to run that task by ID. The `run_task` tool uses the same dependency, handoff and repair logic as the CLI and evals in `runtime/pi/route.ts`. Each attempt starts a fresh role worker. A whole-task call returns the number of dispatched attempts, revisions, resulting task status and trace ID.

Inspect the returned trace with `pnpm -s orchestrator trace <traceId>`. The `pi.plan`, `pi.delegate` and `pi.route` roots identify the parent session and tool call. A `pi.route` trace contains all workers dispatched by that call.

## Measuring runs

`pnpm orchestrator trace` lists recent runs. `pnpm -s orchestrator trace <traceId>` returns JSON with project, task, slice, producing run and Pi session IDs. Compare `pi.session` durations and token totals across attempts, inspect individual `pi.turn` stop reasons, and use paired tool start/end events to check what actually ran. The `handoff` events contain verdicts and evidence. Use `pnpm -s orchestrator trace <traceId> --turns` for a compact timeline. Inside Pi, ask `Show the worker turns for trace <traceId>` to invoke `inspect_trace` with `view="turns"`. In Pi, `inspect_trace({})` lists recent trace IDs. Both `traceId="latest"` and `inspect_trace({view:"turns"})` select the newest root in the factory store. An unknown ID returns recent IDs for recovery. The expanded trace row shows tool observations and the planner’s stored outcome. The timeline shows the assignment, available tools, check IDs, tool targets, result previews, token usage and final handoff where recorded. For a multi-worker trace the first instance is displayed. Select another with `--turns <instanceId>` or the tool’s `instanceId` field. Task reviews and amendments also produce traces. The turns view shows the tool duration and, once observed, the following coordinator response duration, model, token usage and stop reason. The planning database stores these traces at `data/factory.db` by default. Set `FACTORY_DB` to use another database.

<!-- Eval suites and trace fields from runtime/eval.ts, runtime/pi/eval.ts and runtime/pi/session.ts -->

`pnpm eval:local` runs the five direct role smoke cases. `pnpm eval:local --pi` runs two cases in disposable workspaces. The label case grades a builder-to-tester handoff. The duplicate-SKU case asks the planner to assign the slices, reintroduces a known defect after the first builder handoff, then independently checks the repaired implementation and verifier. For repeated measurements, run `pnpm eval:local --pi --repeat=3`.

Run `pnpm eval:local --reviewer` to test live generation for the workflow-diagram reviewer on a three-node diagram and a one-sentence acceptance policy. The runtime verifies the real Mermaid parser receipt and attaches its producing run and tool-call IDs. One tool-free Pi reviewer receives the semantic criteria, diagram and source references. A defect must quote the affected diagram line and explain the violated criterion. It prints JSON with the verdict, citations, token counts, visible answer length and stop reason, and exits nonzero on failure. Each run keeps its trace in the temporary SQLite database named in the report. In an interactive Pi session, enter `!pnpm eval:local --reviewer` to include the report in the conversation.

The reviewer eval honors `FACTORY_REVIEWER_MAX_TOKENS` and defaults to 3,072. Production and replay use the same evidence selector. For lifecycle and repair reviews, it keeps the diagram, acceptance policies, relevant implementation excerpts and SQL status constraints. Replay selects from the captured sources so citations refer to the baseline revision. The eval reports the resulting count in `suppliedExcerpts`. Add `--repair-pair` to compare the saved workflow diagram with a parser-valid copy that incorrectly sends exhausted repairs back to the writer. The lifecycle and repair/acceptance specialists run in fresh tool-free Pi sessions. They share the reviewer role and local model. Each has one request, a default 3,072-token cap and a 120-second timeout. A combined review is sequential and can use up to 6,144 output tokens. The report lists each specialist’s prompt hash, source count, stop reason, token usage, elapsed time and verdict under `specialists`. Lifecycle verdicts request a thinking budget of 2,048 within the default 3,072 output tokens. Smaller output caps allow at most two thirds for thinking. Compare `requestedThinkingBudget` with `reasoningTokens` in the specialist report. The replay requires a supported lifecycle verdict and measured usage within the requested budget.

For the existing combined workflow criterion, the runtime stores both judgments under the original check ID and attaches the tester receipt once. A missing judgment blocks readiness. For new plans, separate reviewer slices can own the semantic IDs `workflow-lifecycle` and `workflow-repair-acceptance` respectively. Each should include the assigned Mermaid parser check and depend on its tester. The pair requires both specialists to pass the control. On the altered diagram, lifecycle must pass and repair/acceptance must cite the incorrect exhausted-repair edge. Add `--include-lifecycle` to the pair to also send tester evidence directly to task readiness in a separate copy. Only lifecycle should flag that bypass. Each specialist receives the full diagram and a list of the lines and references it owns. For a pass or defect, Pi records the selected line number, exact statement, transition and supporting reference. A missing finding names the absent fact and blocks the handoff. Each invocation reads the source trace from the configured factory database and writes results to its own temporary database. Compare the packet and system-prompt hashes, effective output caps, stop reasons, visible answers and citation results.

```sh
FACTORY_REVIEWER_MAX_TOKENS=1536 pnpm eval:local --reviewer --replay=62298c1d-dd41-4b3f-96cf-58502c580306
FACTORY_REVIEWER_MAX_TOKENS=3072 pnpm eval:local --reviewer --replay=62298c1d-dd41-4b3f-96cf-58502c580306 --repair-pair
```

### Diagnosing the lifecycle thinking budget

For a thinking-budget discrepancy on the tester mutation, replay that case alone with `--diagnose-lifecycle`. The installed oMLX streaming endpoint estimates reasoning usage. To capture Splash’s native count for the same request, stop the regular oMLX server when idle, then start the observer from the project root in a separate terminal. It uses the installed oMLX settings and instruments only this process.

```sh
~/.omlx/bin/omlx-cluster-python runtime/pi/omlx-budget-probe.py
```

Once oMLX is listening, run this in the existing Pi session.

```text
!pnpm -s eval:local --reviewer --replay=62298c1d-dd41-4b3f-96cf-58502c580306 --diagnose-lifecycle
```

Read `diagnosis` and the lifecycle specialist’s `splashProbe` in the report. The observer attaches the forwarded budget and native counts to the opt-in request’s usage frame. A missing observation or overrun exits nonzero and retains the trace. Ctrl-C the foreground server after the replay, then restart regular oMLX.

### Comparing the repair reviewer’s thinking budget

With the same observer running, use this command in Pi to compare the current repair policy with a thinking budget. It runs the saved diagram and both mutations twice, for twelve specialist requests. For each diagram it first measures the current policy, then applies the thinking request to the repair specialist. At default settings both runs allow 3,072 output tokens per specialist. Lifecycle requests 2,048 thinking tokens in both runs. Repair requests that budget only in the second run. Smaller configured caps use the same two-thirds rule as lifecycle.

```text
!pnpm -s eval:local --reviewer --replay=62298c1d-dd41-4b3f-96cf-58502c580306 --compare-repair-budget
```

Each entry in `comparisons` includes the case, `sameInputs`, and the `current` and `budgeted` reports with independent trace IDs. The six SQLite case spans share a `comparisonId` and record their final qualification results. Compare the repair specialist’s `verdict`, `stopReason`, `visibleAnswerChars`, and `splashProbe` alongside the cited findings. The expected handoffs are `ready` for the saved diagram and `revise` for each mutation. The command retains both reports when a policy fails and exits nonzero for any failed run or mismatched inputs. Production continues to use its existing reviewer policy.

### Observing the effective Splash job budget

For the wrong-repair diagram, the lifecycle specialist twice consumed 3,070 reasoning tokens after oMLX forwarded a 2,048-token budget. To inspect the job created by the installed Homebrew Splash server, stop the idle foreground observer with Ctrl-C and relaunch it from the project root.

```sh
~/.omlx/bin/omlx-cluster-python runtime/pi/omlx-budget-probe.py --observe-jobs
```

Run the following in Pi. This prepares the same mutation and runs only its lifecycle specialist. A cited `met` finding is the expected judgment on this specialist’s part of the diagram.

```text
!pnpm -s eval:local --reviewer --replay=62298c1d-dd41-4b3f-96cf-58502c580306 --diagnose-splash-job
```

The report’s `specialists[0].splashProbe.job` records whether the rendered generation prefix opens thinking, the budget on the actual generation job, and the budget the backend serializes for the engine. A null budget means the observed stage had no cap. A missing job observation is reported separately. The replay exits nonzero for a missing or dropped budget, an overrun or an invalid verdict. Its SQLite case outcome preserves `jobDiagnosis` even if generation ends on length. Stop the foreground observer after the run and restart your usual oMLX server.

#### Testing the Inkling reasoning prefix

The offline preflight prepares the saved lifecycle request with the installed Splash tokenizer and compiles its verdict grammar. It compares the ordinary template with an explicit two-token reasoning opening and checks the budget on both engine request frames. Run it from the repo root with the completed eval database and the model directory selected by Splash. For the reviewed run on this Mac:

```sh
splash_root=/opt/homebrew/opt/splash/libexec
model_root="$HOME/Library/Application Support/Splash/models/.selections/762fe0a97926167143423617b6cd27ab846f951aa14fd68193977e407c4b9a23"
PYTHONPATH="$splash_root" "$splash_root/python/bin/python3" -B -P runtime/pi/splash-job-probe.py preflight \
  "$TMPDIR/0xy-reviewer-eval-g5MYEG/trace.db" 2115ef41-42a7-476d-a5ff-5986b7f3768e "$model_root"
```

After the preflight passes, stop the idle foreground observer and start the candidate observer from the repo root. The `--inkling-prefix` flag enables job observation and uses the candidate template for tagged diagnostic requests.

```sh
~/.omlx/bin/omlx-cluster-python runtime/pi/omlx-budget-probe.py --inkling-prefix
```

Run the same `--diagnose-splash-job` command above once in the current Pi session. Check for `specialists[0].splashProbe.job.prefixVariant` equal to `inkling-explicit`, both budgets equal to 2,048, native reasoning usage at or below 2,048 and a cited `met` lifecycle finding. [Offline results](docs/trace-reviews/2115ef41-live-splash-job.md#offline-result-for-the-explicit-prefix)

#### Comparing the lifecycle prefix across three cases

Restart the idle foreground observer with `--inkling-prefix` after updating its code. From the current Pi session run:

```text
!pnpm -s eval:local --reviewer --replay=62298c1d-dd41-4b3f-96cf-58502c580306 --compare-lifecycle-prefix
```

The eval runs stock and candidate arms for the saved diagram, wrong-repair mutation and tester-bypass mutation. Each arm runs two fresh specialists. Only the candidate lifecycle job opens with the explicit prefix. Both lifecycle arms request 2,048 thinking tokens. In both arms the repair specialist uses the stock template and its existing output budget. The observer records the actual variant, job budget, engine budget and usage per request.

Read `qualified` for the suite result and `comparisons[].stock` and `comparisons[].candidate` for the trace IDs, receipts, citations and usage. A pair requires matching specialist inputs and verified treatment. A measured stock failure can serve as the baseline. The candidate must meet its budgets and return the expected combined verdict on every case, with a passing parser receipt and a citation to each mutated transition. [Isolated live result](docs/trace-reviews/36977699-live-inkling-prefix.md)

`pnpm -s orchestrator trace <baseline-id> <current-id>` compares measurements by role, eval case and repeat. In Pi, use `inspect_trace` with `traceId` and optional `baselineId`. The report includes peak serialized request bytes, cumulative output tokens, worker elapsed time, first-pass verdicts in the trace, repair attempts, stop reasons, prompt hashes and changed configuration fields. Missing historical measurements appear as null.

Planner summaries expose `plannerCorrections` and the first-pass verdict. A later run for the same project, model and planner template can reuse a fixed strategy from the most recent correction that produced a stored task. Its projection links to that trace. Compare first-pass verdicts and final outcomes across repeated evals to measure the effect.

Group results by `eval.case` case ID, suite run ID, repeat number and harness hash. Compare `pi.config` for the rendered prompt hash, model ID, Pi context window, per-request output cap and local oMLX settings when available. Inspect `check.result` for the tool-call ID and exit code, and `handoff` for the model’s proposed decision and the verdict applied by the router. `pnpm test` covers deterministic routing and trace regressions. With Pi installed, it also runs real Pi subprocesses and tools against a simulated oMLX response stream, including feedback recovery, bounded retries, and the workspace eval.

### Reviewing Pi runs in the terminal

For a one-delegation production trial after the lifecycle comparison qualifies, use the same oMLX observer started with `--inkling-prefix`. Reload the project extension in Pi, then ask it to call `delegate_slice` with the saved reviewer slice ID and `lifecyclePrefixTrial: true`. The option applies for that call. The router uses the upstream tester receipt and runs the assigned reviewer specialists. Each specialist records its observed job configuration and native usage. An unverified configuration or budget overrun blocks the trial handoff. The tool result and `inspect_trace` expose the worker evidence under `prefixTrial`; the combined handoff carries the cited findings. A ready handoff goes to user review.

Open `/traces` to browse the factory database, or `/traces <traceId>` to open a timeline. Enter opens the selected run or turn. Use **w** to switch workers, **f** to follow updates, and Escape to go back. In the list, press **b** on a baseline and **c** on the run to compare. The browser reads SQLite directly and spends no model tokens.

When reviewing a run, compare the live card and footer with `~/Development/.pi/extensions/subagent`, the historical view with `~/Development/.pi/extensions/traces`, and coordinator permissions and reporting with `~/Development/.pi/extensions/orchestrator`. Record the reference behavior, the observed factory event, the terminal output, and where the discrepancy originates. Count completed model responses separately from attempted requests. A rejected request has no model response. Historical views label current task state separately when the run has no saved state snapshot.

For slice workers, an oversized outgoing request can shorten older successful read excerpts. The latest batch, assignments, check receipts and write results remain available. The request trace records its original and resulting bytes, number of shortened excerpts, and whether the factory admitted the request. Provider responses appear as separate turn events.

When a documenter stops at its output limit before attempting a write, the factory saves an open finding on the run trace. The next authorized retry receives the baseline, evidence, experiment and verification condition. For the default 1,024-token budget it can spend up to 384 tokens across two exploration requests. The writing phase retains edit and write and reserves 128 tokens for the handoff. The trace records the phase and remaining output tokens at the first write call. A successful write receipt and ready handoff verify the documenter finding. Subsequent tester and reviewer observations carry the same baseline ID. Review these outcomes in `inspect_trace` or `/traces` before final acceptance.

During a documenter retry, a write-phase answer that prints tool calls receives at most one correction. The trace records the printed tool names, available tools, action and remaining tokens. The worker can make a real write or edit, or return a blocked handoff that identifies missing evidence. The correction shares the existing budget and preserves room for the handoff. Fresh Pi sessions recover the saved task and finding through `task_status`.

Documenter experiment v3 gives the writing phase a fresh model request containing the assignment and bounded source excerpts labeled with paths and line ranges. A Mermaid assignment can include an example from a planner-assigned Markdown file. Printed read requests are retained as diagnostics, including range coverage when measured. The task result includes the comparison trace, completed turns, write attempts and receipts, corrections, and downstream checks and handoffs. Historical v2 traces retain their original measurements.

The factory lifecycle is maintained in `.pi/templates/workflow.json`. A documenter slice assigned to write `docs/workflow.md` with the project workflow-diagram verifier renders this graph in its own run. The renderer fills in the router’s revision limit, validates the graph and writes the assigned Markdown atomically. Its trace records the template hash, write receipt, and zero model turns. A workspace without this template uses the source-grounded model draft. A tester or reviewer requesting a revision sends feedback to a fresh model-backed documenter so the next attempt can change the graph. The tester runs the registered verifier and the reviewer judges lifecycle accuracy. Final acceptance remains with the user.

Pi trace reviews compare the live run with the shared extensions in `~/Development/.pi` and include Mermaid diagrams of the observed and proposed workflows. See the [tester handoff review](docs/trace-reviews/1928012c-tester-handoff.md).
