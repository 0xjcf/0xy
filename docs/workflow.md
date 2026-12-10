# Workflow

```mermaid
flowchart TD
  n_goal(("Project goal"))
  n_plan["Planner saves task brief, checks and dependent slices"]
  n_select["Select a slice with ready upstream handoffs"]
  n_run["Start a fresh run for the assigned role"]
  n_writer["Produce the assigned artifact and write receipt"]
  n_test["Tester runs assigned checks and records receipts"]
  n_review["Reviewer compares the artifact and evidence with the brief"]
  n_role{"Which role owns the slice?"}
  n_verdict{"Validated handoff?"}
  n_repair{"Within 2 writer repairs?"}
  n_reset["Return defects to the writer and invalidate dependent handoffs"]
  n_save["Save handoff and move slice to review"]
  n_pending{"More slices to run?"}
  n_blocked(("Blocked task and recorded reason"))
  n_ready(("Task ready for review"))
  n_accept(("Await final acceptance by user"))
  n_goal --> n_plan
  n_plan -->|"Task and slice assignments"| n_select
  n_select -->|"Eligible slice"| n_run
  n_run --> n_role
  n_role -->|"Builder or documenter"| n_writer
  n_role -->|"Tester"| n_test
  n_role -->|"Reviewer"| n_review
  n_role -->|"Other assigned role"| n_verdict
  n_writer -->|"Artifact receipt"| n_verdict
  n_test -->|"Check evidence"| n_verdict
  n_review -->|"Review findings"| n_verdict
  n_verdict -->|"Ready"| n_save
  n_verdict -->|"Tester or reviewer requests revision"| n_repair
  n_verdict -->|"Blocked or failed run"| n_blocked
  n_repair -->|"Yes"| n_reset
  n_repair -->|"Limit exceeded"| n_blocked
  n_reset -->|"Writer feedback"| n_select
  n_save --> n_pending
  n_pending -->|"Yes"| n_select
  n_pending -->|"No"| n_ready
  n_ready -->|"Human handoff"| n_accept
```
