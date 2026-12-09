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

Use `{{name}}` for a required value. The renderer substitutes strings and numbers once, preserves literal braces in supplied values, and reports missing slots before model dispatch. The task and project packets carry the goal, brief, assignments, handoffs and feedback as user input. The traces capture the rendered system prompt.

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
| Reviewer | 1,536 | 120 s |
| Documenter | 1,024 | 90 s |
| Orchestrator | 1,024 | 90 s |

The orchestrator CLI routes slices in code and consumes no model tokens of its own. Its budget applies to a direct orchestrator model invocation. Set a role override such as `FACTORY_BUILDER_MAX_TOKENS=3072` or `FACTORY_TESTER_TIMEOUT_MS=90000`. `FACTORY_TIMEOUT_MS` sets the fallback timeout for all roles.

## Projects, tasks and slice agents

The project owns the workspace. The planner takes the project goal and creates tasks, writes their briefs, and assigns focused slices to builder, tester, reviewer or documenter agents. The full task brief stays in SQLite. A planned worker gets its own deliverable, scope, constraints, starting files and assigned criteria. Testers get the executable checks, and reviewers and documenters get relevant upstream check receipts. Successful edit and write calls supply changed paths and producing run IDs. Legacy slices with no stored assignments use the original brief. It gives the intended outcome, scope, constraints and acceptance checks. Each slice names the checks it owns by task-local ID and can point its worker to up to three existing workspace files via `readFirst`. The planner lists the executable and arguments for each tester check. Each executable criterion needs a tester downstream of all writers assigned that criterion. Criteria for human or reviewer judgment can omit the command. The factory validates the graph and starting paths before saving the plan.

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

The Pi handoff carries the producing slice ID, run ID, role, a summary of up to 800 characters, and the observed results of named checks. Each downstream session receives its direct inputs and builder references for feedback. Tester and reviewer findings can request two automatic repairs per builder slice. Each repair reruns the builder and invalidates its descendants. After exhaustion, inspect the finding and use `run-slice` on the blocked builder to explicitly retry. Successful slices reach review. Final acceptance belongs to the project workflow.

Pi limits the initial task packet to 8,000 bytes, each serialized model request to 24 KiB, and each session to 12 model requests. Output tokens are charged across turns. Large tool results carry a narrowing hint. Reads keep up to 3 KiB, searches and shell output up to 2 KiB, and listings up to 1 KiB.

For planner-created tester slices, `run_check({id})` executes the stored command in the project workspace. The latest result for every assigned ID must pass for a ready handoff. A shell diagnostic supplies no check credit. If the tester claims ready after a failure and a single upstream builder owns all failed checks, the factory routes the receipts back to that builder. Missing evidence or an ambiguous repair target blocks that attempt. Older slices without named checks use shell evidence and require successful execution with no outstanding command failures. The tester runs with the permissions of its Pi process.

## Delegating from interactive Pi

Start `pi` in this repository and allow the project extensions to load. In an existing session, use `/reload`. Give Pi the outcome you want, for example:

> Plan CSV inventory imports. We need to accept valid rows and report duplicate SKUs. Show me the tasks, each task’s brief and acceptance checks, and the slices assigned to each role.

In this project the parent model can call `plan_project`, `delegate_slice`, `run_task`, `task_status` and `inspect_trace`. In an existing session use `/reload` to load the coordinator. Launch `FACTORY_PI_MODE=general pi` for ordinary Pi tools in the same project.

While a factory worker runs, a widget above the Pi editor shows the worker’s assignment, model, available tools and current activity. Context uses the last completed model turn’s reported token usage. Separate meters show serialized request size, cumulative output tokens, request count and elapsed time against their limits. The request-size meter changes color at 85% of the cap. Each new request also records its exact byte count in a `pi.request` trace event.

Pi calls `plan_project` with the requested deliverable. The planner starts with up to ten task IDs and short titles. A temporary index and individual task files let it search the rest of the backlog and read selected full briefs. It reads the workspace as needed, then returns the plan or a clarification question. After three exploration rounds, or when a subsequent request reaches 75% of the 24 KiB cap, the runtime asks for a final answer with tools disabled. If necessary it shortens older tool results to fit. The `pi.request` event records the original size, final size and number of shortened results. A planning failure includes its trace ID. The factory saves the planner’s tasks, briefs, slice assignments and dependencies together in SQLite. The result includes project, task, slice and trace IDs.

When you want execution, ask Pi to run a slice from the plan. `delegate_slice` accepts its `sliceId`, dispatches the assigned worker with its slice-specific inputs, and returns its handoff. For example:

> Run the duplicate-detection builder slice from that plan and show me its handoff.

To execute all pending slices of a planned task, ask Pi to run that task by ID. The `run_task` tool uses the same dependency, handoff and repair logic as the CLI and evals in `runtime/pi/route.ts`. Each attempt starts a fresh role worker. A whole-task call returns the number of dispatched attempts, revisions, resulting task status and trace ID.

Inspect the returned trace with `pnpm -s orchestrator trace <traceId>`. The `pi.plan`, `pi.delegate` and `pi.route` roots identify the parent session and tool call. A `pi.route` trace contains all workers dispatched by that call.

## Measuring runs

`pnpm orchestrator trace` lists recent runs. `pnpm -s orchestrator trace <traceId>` returns JSON with project, task, slice, producing run and Pi session IDs. Compare `pi.session` durations and token totals across attempts, inspect individual `pi.turn` stop reasons, and use paired tool start/end events to check what actually ran. The `handoff` events contain verdicts and evidence. The planning database stores these traces at `data/factory.db` by default. Set `FACTORY_DB` to use another database.

<!-- Eval suites and trace fields from runtime/eval.ts, runtime/pi/eval.ts and runtime/pi/session.ts -->

`pnpm eval:local` runs the five direct role smoke cases. `pnpm eval:local --pi` runs two cases in disposable workspaces. The label case grades a builder-to-tester handoff. The duplicate-SKU case asks the planner to assign the slices, reintroduces a known defect after the first builder handoff, then independently checks the repaired implementation and verifier. For repeated measurements, run `pnpm eval:local --pi --repeat=3`.

`pnpm -s orchestrator trace <baseline-id> <current-id>` compares measurements by role, eval case and repeat. In Pi, use `inspect_trace` with `traceId` and optional `baselineId`. The report includes peak serialized request bytes, cumulative output tokens, worker elapsed time, first-pass verdicts in the trace, repair attempts, stop reasons, prompt hashes and changed configuration fields. Missing historical measurements appear as null.

Group results by `eval.case` case ID, suite run ID, repeat number and harness hash. Compare `pi.config` for the rendered prompt hash, model ID, Pi context window, per-request output cap and local oMLX settings when available. Inspect `check.result` for the tool-call ID and exit code, and `handoff` for the model’s proposed decision and the verdict applied by the router. `pnpm test` covers deterministic routing and trace regressions. With Pi installed, it also runs real Pi subprocesses and tools against a simulated oMLX response stream, including feedback recovery, bounded retries, and the workspace eval.
