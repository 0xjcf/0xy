"""Protocol test for the foreground observer, independent of Metal and model weights."""
import asyncio
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4


path = Path(__file__).resolve().parents[1] / "runtime/pi/omlx-budget-probe.py"
spec = importlib.util.spec_from_file_location("budget_probe", path)
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)

child_spec = importlib.util.spec_from_file_location("job_probe", path.with_name("splash-job-probe.py"))
child = importlib.util.module_from_spec(child_spec)
child_spec.loader.exec_module(child)


class Frontend:
    def chat_job(self, body, **kwargs):
        assert "x_0xy_job_probe" not in body
        return SimpleNamespace(thinking=body["thinking"], thinking_token_budget=body.get("effective"))


class Backend:
    def _thinking_budget(self, job):
        if job.thinking_token_budget is None:
            return None
        return SimpleNamespace(tokens=job.thinking_token_budget)


dialect = SimpleNamespace(usage_dict=lambda result, job: result)
child.observe_jobs(Frontend, Backend, dialect)


class Adapter:
    def _serve_command(self, port):
        raise NotImplementedError

    @staticmethod
    def _final_output(state):
        return state.usage["completion_tokens"]

    async def _stream(self, body, request_id, path):
        await asyncio.sleep(0)  # Force concurrent requests to interleave.
        job = Frontend().chat_job(body)
        Backend()._thinking_budget(job)
        usage = dialect.usage_dict(body["fixture_usage"].copy(), job)
        yield self._final_output(SimpleNamespace(usage=usage))


probe.observe_adapter(Adapter, observe_jobs=True)


async def run(enabled, budget, native, mismatch=False, job_probe=False, thinking=False, stock=False):
    rid = str(uuid4())
    output = []
    async def app(scope, receive, send):
        await send({"type": "http.response.start", "headers": [(b"x-omlx-request-id", rid.encode())]})
        await send({"type": "http.response.body", "body": b'data: {"choices":[{"delta":{"content":"fixture"}}]}\n\n'})
        body = {"thinking": thinking, "effective": budget if thinking else None,
                "fixture_usage": {"completion_tokens": 300, "completion_tokens_details": {"reasoning_tokens": native}}}
        if budget is not None:
            body["thinking_token_budget"] = budget
        async for total in Adapter()._stream(body, str(uuid4()) if mismatch else rid, "/v1/chat/completions"):
            chunk = {"choices": [], "usage": {"completion_tokens": total}}
            await send({"type": "http.response.body", "body": b"data: " + json.dumps(chunk,separators=(",", ":")).encode() + b"\n\n"})

    async def send(message):
        output.append(message)

    await probe.ProbeMiddleware(app)({"type": "http", "path": "/v1/chat/completions",
        "headers": [(b"x-0xy-budget-probe",b"job-stock" if stock else b"job" if job_probe else b"1")] if enabled else []}, None, send)
    assert len(output) == 3
    assert output[1]["body"] == b'data: {"choices":[{"delta":{"content":"fixture"}}]}\n\n'
    chunk = json.loads(output[2]["body"][6:])
    assert chunk["usage"] == {"completion_tokens":300}
    if enabled and not mismatch:
        expected = {"requestId":rid, "forwardedThinkingBudget":budget,
            "nativeReasoningTokens":native,"nativeOutputTokens":300}
        if job_probe:
            expected.update(jobRequested=True, job={"renderedThinking":thinking,
                "jobThinkingBudget":budget if thinking else None, "engineThinkingBudget":budget if thinking else None})
        if stock:
            expected["stockRequested"] = True
            expected["job"]["prefixVariant"] = "stock"
        assert chunk["splash_budget_probe"] == expected
    else:
        assert "splash_budget_probe" not in chunk


async def main():
    await asyncio.gather(run(True, 128, 120), run(True, None, None), run(False, 64, 30),
                         run(True, 128, 120, True), run(True, 128, 120, job_probe=True),
                         run(True, 128, 120, job_probe=True, thinking=True),
                         run(True, None, 120, job_probe=True, stock=True))


asyncio.run(main())
