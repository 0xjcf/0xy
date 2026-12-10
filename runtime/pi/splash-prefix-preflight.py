"""Prepare the saved reviewer request twice using the installed Splash CPU frontend."""

import argparse
import hashlib
import json
import math
import sqlite3
import subprocess
from pathlib import Path
from types import SimpleNamespace

from install import assembly
from server.backend import NativeBackend, thinking_end_tokens
from server.chat_format import INKLING2
from server.chat_templates import ChatTemplates
from server.constraints import ConstraintFactory, stop_token_ids, validate_tokenizer
from server.dialects import openai
from server.frontend import Frontend
from transformers import AutoTokenizer


def saved_request(database, trace_id):
    # Only completed, checkpointed eval snapshots can be opened as immutable.
    wal = Path(str(database) + "-wal")
    if wal.exists() and wal.stat().st_size:
        raise ValueError("Use a completed, checkpointed eval database")
    db = sqlite3.connect(database.resolve().as_uri() + "?immutable=1", uri=True)
    try:
        rows = db.execute(
            "SELECT input FROM trace_spans WHERE trace_id=? AND operation='pi.session' "
            "AND json_extract(input,'$.specialty')='workflow-lifecycle'", (trace_id,)
        ).fetchall()
    finally:
        db.close()
    if len(rows) != 1:
        raise ValueError("Expected exactly one saved lifecycle reviewer session")
    session = json.loads(rows[0][0])
    if session["tools"] or session["maxTokens"] != 3072:
        raise ValueError("Expected the tool-free reviewer with a 3072-token output cap")
    module = Path(__file__).with_name("workflow-review.mjs").resolve().as_uri()
    schema = subprocess.run(
        ["node", "--input-type=module", "-e",
         "import {readFileSync} from 'node:fs';"
         "const {reviewResponseFormat} = await import(process.argv[1]);"
         "console.log(JSON.stringify(reviewResponseFormat(JSON.parse(readFileSync(0)).ownedEvidence)));",
         module],
        input=session["prompt"], text=True, capture_output=True, check=True,
    )
    return {
        "model": session["model"],
        "messages": [{"role": "system", "content": session["systemPrompt"]},
                     {"role": "user", "content": session["prompt"]}],
        "max_tokens": session["maxTokens"], "thinking_token_budget": 2048,
        "reasoning_effort": "none", "response_format": json.loads(schema.stdout),
    }


def offline_frontend(root, model):
    chat_format = assembly.family(root).chat_format
    if chat_format != INKLING2:
        raise ValueError("Select the Inkling 2 model used by the reviewer")
    tokenizer = AutoTokenizer.from_pretrained(root / "tokenizer", local_files_only=True,
                                              trust_remote_code=False)
    validate_tokenizer(tokenizer, chat_format)
    templates = ChatTemplates(tokenizer, opens_own_message=True)
    # The CPU grammar needs vocabulary and mask dimensions normally sent by Metal.
    vocab = assembly.vocabulary(root)
    ready = SimpleNamespace(max_context_tokens=64000, max_concurrent_requests=1,
                            vision=False, vocabulary_size=vocab, mask_rows=1,
                            stop_token_ids=stop_token_ids(tokenizer, chat_format))
    backend = NativeBackend(SimpleNamespace(capabilities=ready), tokenizer, None,
                            thinking_end_tokens(tokenizer, templates.select(None).thinking_end, chat_format))
    constraints = ConstraintFactory(ConstraintFactory.table(tokenizer, chat_format, vocab), ready)
    return Frontend(tokenizer, backend, model, math.inf, constraint_factory=constraints,
                    chat_templates=templates, chat_format=chat_format, thinking_codec=None,
                    response_store=None)


def prepare(frontend, body):
    job = frontend.prepare(body, deadline=math.inf)
    frame = frontend.backend._generation_request(job).frame
    if job.constraint is None or job.response_validator is None:
        raise ValueError("Structured verdict grammar is missing")
    return frame.prompt_tokens, {
        "promptTokens": len(frame.prompt_tokens), "renderedThinking": job.thinking,
        "generationPrefixTokens": frame.generation_prompt_tokens,
        "prefixVariant": getattr(job, "_factory_probe", {}).get("prefixVariant"),
        "jobThinkingBudget": job.thinking_token_budget,
        "engineThinkingBudget": frame.thinking_budget.tokens if frame.thinking_budget else None,
        "outputCap": frame.logical_max_output_tokens,
    }


def main(observe_jobs):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("trace_id")
    parser.add_argument("model_root", type=Path)
    args = parser.parse_args()
    body = saved_request(args.database, args.trace_id)
    frontend = offline_frontend(args.model_root, body["model"])
    observe_jobs(Frontend, NativeBackend, openai, explicit_prefix=True)
    after, candidate = prepare(frontend, {**body, "x_0xy_job_probe": "offline-prefix"})
    stock_tokens, tagged_stock = prepare(frontend, {
        **body, "x_0xy_job_probe": "offline-stock", "x_0xy_stock_template": True,
    })
    # An ordinary request on the same observer must still use the model's stock template.
    before, control = prepare(frontend, body)
    opening = INKLING2.think_start_ids
    prefix_only = after == before + opening and candidate["generationPrefixTokens"] == len(opening)
    passed = (
        prefix_only and not control["renderedThinking"] and candidate["renderedThinking"]
        and stock_tokens == before and tagged_stock == {**control, "prefixVariant": "stock"}
        and control["engineThinkingBudget"] is None and control["jobThinkingBudget"] is None
        and candidate["engineThinkingBudget"] == candidate["jobThinkingBudget"] == 2048
        and control["prefixVariant"] is None and candidate["prefixVariant"] == "inkling-explicit"
        and control["outputCap"] == candidate["outputCap"] == 3072
    )
    print(json.dumps({
        "traceId": args.trace_id, "passed": passed, "onlyAddedThinkingPrefix": prefix_only,
        "thinkingPrefixIds": opening, "control": control, "taggedStock": tagged_stock, "candidate": candidate,
        "promptHashes": {m["role"]: hashlib.sha256(m["content"].encode()).hexdigest()
                         for m in body["messages"]},
    }, indent=2))
    if not passed:
        raise SystemExit(1)
