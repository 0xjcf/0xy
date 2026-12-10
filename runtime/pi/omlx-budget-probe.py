"""Run the installed oMLX CLI with a request-scoped Splash usage observer."""

import json
import sys
from contextvars import ContextVar
from functools import wraps
from pathlib import Path
from uuid import UUID


_active = ContextVar("splash_budget_probe", default=None)


def count(value):
    return value if type(value) is int and value >= 0 else None


def observe_adapter(engine, observe_jobs=False, explicit_prefix=False):
    """Read the final chat body and native usage before oMLX reduces that usage."""
    stream = engine._stream
    final_output = engine._final_output

    @wraps(stream)
    def observed_stream(self, body, request_id=None, path="/v1/chat/completions"):
        probe = _active.get()
        if probe is not None and path == "/v1/chat/completions":
            probe["requestId"] = request_id
            probe["forwardedThinkingBudget"] = count(body.get("thinking_token_budget"))
            if observe_jobs and probe.get("jobRequested"):
                body = {**body, "x_0xy_job_probe": request_id}
                if probe.get("stockRequested"):
                    body["x_0xy_stock_template"] = True
        return stream(self, body, request_id, path)

    @wraps(final_output)
    def observed_final(state):
        probe = _active.get()
        if probe is not None and "requestId" in probe:
            details = state.usage.get("completion_tokens_details") or {}
            probe["nativeReasoningTokens"] = count(details.get("reasoning_tokens"))
            probe["nativeOutputTokens"] = count(state.usage.get("completion_tokens"))
            job = state.usage.get("factory_job_probe")
            if isinstance(job, dict) and job.get("requestId") == probe["requestId"]:
                keys = ("jobThinkingBudget", "engineThinkingBudget")
                if type(job.get("renderedThinking")) is bool and all(
                    key in job and (job[key] is None or count(job[key]) is not None)
                    for key in keys
                ):
                    probe["job"] = {key: job[key] for key in ("renderedThinking", *keys)}
                    if job.get("prefixVariant") in ("inkling-explicit", "stock"):
                        probe["job"]["prefixVariant"] = job["prefixVariant"]
        return final_output(state)

    engine._stream = observed_stream
    engine._final_output = staticmethod(observed_final)

    if observe_jobs:
        serve_command = engine._serve_command

        @wraps(serve_command)
        def observed_command(self, port):
            binary, *args = serve_command(self, port)
            root = Path(binary).resolve().parents[1] / "libexec"
            python = root / "python/bin/python3"
            if not python.is_file() or not (root / "install/launcher.py").is_file():
                raise RuntimeError("Job observation requires the packaged Splash launcher")
            script = Path(__file__).resolve().with_name("splash-job-probe.py")
            stage = "launcher-prefix" if explicit_prefix else "launcher"
            return [str(python), "-B", "-u", "-P", str(script), stage, str(root), *args]

        engine._serve_command = observed_command


class ProbeMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        probe_mode = dict(scope.get("headers", [])).get(b"x-0xy-budget-probe")
        if (
            scope["type"] != "http"
            or scope.get("path") != "/v1/chat/completions"
            or probe_mode not in (b"1", b"job", b"job-stock")
        ):
            return await self.app(scope, receive, send)
        probe = {"jobRequested": True} if probe_mode in (b"job", b"job-stock") else {}
        if probe_mode == b"job-stock":
            probe["stockRequested"] = True
        token = _active.set(probe)
        request_id = None

        async def send_observed(message):
            nonlocal request_id
            if message["type"] == "http.response.start":
                for key, value in message.get("headers", []):
                    if key.lower() == b"x-omlx-request-id":
                        try:
                            request_id = str(UUID(value.decode("ascii")))
                        except (ValueError, UnicodeError):
                            pass
            # The installed streaming route yields a distinct SSE frame for usage.
            # Keep all generated text and non-usage frames on their original path.
            body = message.get("body", b"")
            if (
                request_id
                and probe.get("requestId") == request_id
                and body.startswith(b"data: {")
                and b'"choices":[]' in body
                and b'"usage":{' in body
            ):
                chunk = json.loads(body[6:])
                if chunk.get("choices") == [] and isinstance(chunk.get("usage"), dict):
                    chunk["splash_budget_probe"] = probe.copy()
                    message = {**message, "body": b"data: " + json.dumps(chunk).encode() + b"\n\n"}
            await send(message)

        try:
            await self.app(scope, receive, send_observed)
        finally:
            _active.reset(token)


def main():
    # Install in this process only. Keep the CLI's normal bind-before-model-load
    # and settings initialization order; the app is loaded by uvicorn afterward.
    import uvicorn
    from omlx import cli

    explicit_prefix = "--inkling-prefix" in sys.argv[1:]
    if explicit_prefix:
        sys.argv.remove("--inkling-prefix")
    observe_jobs = explicit_prefix or "--observe-jobs" in sys.argv[1:]
    if "--observe-jobs" in sys.argv[1:]:
        sys.argv.remove("--observe-jobs")
    load = uvicorn.Config.load

    def load_observed(config):
        load(config)
        if config.app == "omlx.server:app":
            from omlx.engine.splash import SplashEngine
            observe_adapter(SplashEngine, observe_jobs, explicit_prefix)
            config.loaded_app = ProbeMiddleware(config.loaded_app)

    uvicorn.Config.load = load_observed
    sys.argv = ["omlx", "serve", *sys.argv[1:]]
    cli.main()


if __name__ == "__main__":
    main()
