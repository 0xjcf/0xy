## Pi trace reviews

Compare each reviewed 0xy session with the relevant extensions under `~/Development/.pi/extensions/`. Cite the reference behavior and identify how it applies to the observed run.

Save the review under `docs/trace-reviews/` with its trace ID. Include a Mermaid model of the observed flow and a separate model of each proposed change. Use blue circles for inputs, rectangles for tasks, diamonds with labeled branches for decisions, green circles for successful outputs, and red circles for failures. Identify what was observed in the live session, what was verified in a replay, and what still awaits a live run.

## Git commits

Use `<type>(<scope>): <summary>`. Use `0xy` for product deliverables, including the kanban board, and `calibration` for agent behavior, runtime experiments, evals, and trace reviews. Use `repo` for shared repository conventions. When a change has a saved task or trace, include its ID in the commit body. Split independent product and calibration changes into separate commits.
