"""Codex: does a hook's output reach the model mid-turn (PostToolUse) and beside a prompt?

    python3 scripts/verify-cli/codex/inject.py <label> <codex-bin> <port> [case ...]

Offline, as `turn_hooks.py`: a private `CODEX_HOME` with a launch-only provider
at `stub_openai.py`'s Responses endpoint, a hook that prints a marker word
(`STUBMARK-<WORD>`), and a `codex exec` turn whose prompt makes the stub call a
tool, so a turn has two model requests. The stub logs every marker a request
carries (history included): one first seen in the request that holds a tool
output was injected mid-turn. Evidence for `tabs_mcp::NOTICE`'s hook hint
(docs/tab_coordination_plan.md, section 5). Only events the app already
registers (`UserPromptSubmit`, `PostToolUse`) are used: a new event would make
the user trust the hooks again. `--dangerously-bypass-hook-trust` is for this
scratch home only.

Cases (default: all):

  post_json     PostToolUse prints {"hookSpecificOutput": {"hookEventName":
                "PostToolUse", "additionalContext": "STUBMARK-POSTJSON"}}
  post_plain    PostToolUse prints the bare word
  prompt_plain  UserPromptSubmit prints the bare word
  prompt_json   UserPromptSubmit prints the same JSON shape

Output: tmp/verify-cli/codex/<label>/inject/<case>/result.txt. Tab variables unset.
"""
import json
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
import common  # noqa: E402
import turn_hooks as th  # noqa: E402

CASES = ["post_json", "post_plain", "prompt_plain", "prompt_json"]


def body_for(case):
    event = "PostToolUse" if case.startswith("post") else "UserPromptSubmit"
    word = "POSTJSON" if case == "post_json" else "POSTPLAIN" if case == "post_plain" else \
        "PROMPTPLAIN" if case == "prompt_plain" else "PROMPTJSON"
    if case.endswith("json"):
        out = ("printf '%s\\n' '{\"hookSpecificOutput\":{\"hookEventName\":\"" + event
               + "\",\"additionalContext\":\"STUBMARK-" + word + "\"}}'")
    else:
        out = f"echo STUBMARK-{word}"
    return event, word, f"cat >/dev/null; {out}"


def run_case(binary, base, case, port, log):
    out = os.path.join(base, case)
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out)
    home = th.Home(out, port)
    event, word, body = body_for(case)
    hook = os.path.join(out, "hook.sh")
    with open(hook, "w") as f:
        f.write(f"#!/bin/sh\n{body}\n")
    os.chmod(hook, 0o755)
    block, _ = th.block(event, hook)
    head = (f'model = "stub"\nmodel_provider = "stub"\napproval_policy = "never"\nsandbox_mode = "read-only"\n\n'
            f'[model_providers.stub]\nname = "stub"\nbase_url = "http://127.0.0.1:{port}/v1"\n'
            f'env_key = "STUB_API_KEY"\nwire_api = "responses"\nrequires_openai_auth = false\n'
            f'supports_websockets = false\nrequest_max_retries = 0\nstream_max_retries = 0\n\n'
            f'[projects."{home.work}"]\ntrust_level = "trusted"\n\n')
    with open(home.config, "w") as f:
        f.write(head + block)
    env = common.clean_environ(home.env())
    mark = len(open(log).readlines())
    call = None
    for tool, arg in (("exec_command", {"cmd": "echo probe-ok"}), ("shell", {"command": ["echo", "probe-ok"]})):
        mark = len(open(log).readlines())
        r = subprocess.run([binary, "exec", "--skip-git-repo-check", "--dangerously-bypass-hook-trust",
                            f"STUB:CALL {tool} {json.dumps(arg)}"],
                           cwd=home.work, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=180)
        rows = [json.loads(x) for x in open(log).readlines()[mark:] if x.startswith("{")]
        rows = [x for x in rows if x.get("path", "").endswith("/responses")]
        if any(x["tool_results"] for x in rows):
            call = tool
            break
    shutil.copy(log, os.path.join(out, "requests.jsonl"))
    verdict = []
    for i, x in enumerate(rows):
        seen = f"STUBMARK-{word}" in x["marks"]
        verdict.append(f"request {i}: tool_results={len(x['tool_results'])} marks={x['marks']} -> "
                       f"{'carries' if seen else 'lacks'} STUBMARK-{word}")
    first = bool(rows) and f"STUBMARK-{word}" in rows[0]["marks"]
    mid = any(x["tool_results"] and f"STUBMARK-{word}" in x["marks"] for x in rows)
    verdict.append(f"exit {r.returncode}; tool {call}; model requests: {len(rows)}")
    verdict.append("RESULT: " + ("reaches the model beside the prompt (first request)" if first else
                                 "reaches the model mid-turn (after the tool output)" if mid else
                                 "NOT seen by the model"))
    with open(os.path.join(out, "result.txt"), "w") as f:
        f.write("\n".join(verdict) + "\n\n--- stderr\n" + r.stderr[-3000:] + "\n--- stdout\n" + r.stdout[-1500:])
    print(f"== {case}\n" + "\n".join(verdict))


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binary, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    cases = sys.argv[4:] or CASES
    base = common.out_dir("codex", label, "inject")
    log = os.path.join(base, "stub.jsonl")
    open(log, "w").close()
    stub = common.start_stub("stub_openai.py", port, log)
    try:
        for case in cases:
            run_case(binary, base, case, port, log)
    finally:
        stub.terminate()


if __name__ == "__main__":
    main()
