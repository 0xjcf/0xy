"""Observe generation-job fields inside the temporary Homebrew Splash server."""

import runpy
import sys
from copy import copy
from functools import wraps
from pathlib import Path


def prefix_frontend(frontend):
    from server.chat_format import INKLING2
    from server.chat_templates import ChatTemplates

    if frontend.chat_format != INKLING2:
        raise ValueError("The prefix experiment requires the Inkling 2 chat format")
    source = frontend.tokenizer.get_chat_template()
    suffix = "{% if add_generation_prompt %}" + INKLING2.think_open + "{% endif %}"
    # Rendering options and counters stay shared. Only this preparation sees the override.
    scoped = copy(frontend)
    scoped.chat_templates = ChatTemplates(
        frontend.tokenizer, override=source + suffix, opens_own_message=True
    )
    return scoped


def observe_jobs(frontend, backend, openai, explicit_prefix=False):
    chat_job = frontend.chat_job
    thinking_budget = backend._thinking_budget
    usage_dict = openai.usage_dict

    @wraps(chat_job)
    def tagged_job(self, body, **kwargs):
        request_id = body.pop("x_0xy_job_probe", None)
        stock_requested = body.pop("x_0xy_stock_template", False)
        use_prefix = explicit_prefix and request_id is not None and not stock_requested
        if use_prefix:
            if body.get("tools") or body.get("thinking_token_budget") != 2048:
                raise ValueError("Expected a tool-free 2048-token budget diagnostic")
            self = prefix_frontend(self)
        job = chat_job(self, body, **kwargs)
        if request_id is not None:
            job._factory_probe = {
                "requestId": request_id,
                "renderedThinking": job.thinking,
                "jobThinkingBudget": job.thinking_token_budget,
            }
            if use_prefix:
                job._factory_probe["prefixVariant"] = "inkling-explicit"
            elif stock_requested:
                job._factory_probe["prefixVariant"] = "stock"
        return job

    @wraps(thinking_budget)
    def observed_budget(self, job):
        controller = thinking_budget(self, job)
        if hasattr(job, "_factory_probe"):
            job._factory_probe["engineThinkingBudget"] = (
                controller.tokens if controller is not None else None
            )
        return controller

    @wraps(usage_dict)
    def observed_usage(result, job):
        usage = usage_dict(result, job)
        if hasattr(job, "_factory_probe"):
            usage["factory_job_probe"] = job._factory_probe.copy()
        return usage

    frontend.chat_job = tagged_job
    backend._thinking_budget = observed_budget
    openai.usage_dict = observed_usage


def main():
    stage = sys.argv.pop(1)
    if stage == "preflight":
        experiment = runpy.run_path(str(Path(__file__).with_name("splash-prefix-preflight.py")))
        experiment["main"](observe_jobs)
        return
    if stage in ("server", "server-prefix"):
        from server.backend import NativeBackend
        from server.dialects import openai
        from server.frontend import Frontend

        observe_jobs(Frontend, NativeBackend, openai, explicit_prefix=stage == "server-prefix")
        runpy.run_module("server.server", run_name="__main__", alter_sys=True)
        return

    if stage not in ("launcher", "launcher-prefix"):
        raise ValueError("Expected a Splash launcher or server stage")
    sys.path.insert(0, sys.argv.pop(1))
    from install import launcher

    # Retain Splash's startup checks, locks, interpreter, flags and child environment.
    server = launcher._server

    def observed_server(*args):
        command, env = server(*args)
        index = command.index("-m")
        if command[index + 1] != "server.server":
            raise RuntimeError("Unsupported Splash server entry point")
        command[index:index + 2] = [str(Path(__file__).resolve()), stage.replace("launcher", "server")]
        return command, env

    launcher._server = observed_server
    raise SystemExit(launcher.main())


if __name__ == "__main__":
    main()
