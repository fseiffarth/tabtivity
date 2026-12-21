"""Copilot: does a hook's `additionalContext` reach the model mid-turn (postToolUse) and beside a prompt?

    python3 scripts/verify-cli/copilot/inject.py <label> <copilot-bin> <port> [case ...]

Offline, as `hooks.py`: a scratch `COPILOT_HOME`, BYOK against `stub_openai.py`
(chat completions), a user hook file that prints a marker word
(`STUBMARK-<WORD>`), and a `copilot -p` turn whose prompt makes the stub call
the `bash` tool, so a turn has two model requests. The stub logs every marker a
request carries (history included): one first seen in the request that holds a
tool result was injected mid-turn. Evidence for `tabs_mcp::NOTICE`'s hook hint
(docs/tab_coordination_plan.md, section 5). `copilot help hooks` says
userPromptSubmitted and postToolUse hooks "can add `additionalContext`".

Cases (default: all):

  post_json     postToolUse prints {"additionalContext": "STUBMARK-POSTJSON"}
  post_plain    postToolUse prints the bare word
  prompt_json   userPromptSubmitted prints {"additionalContext": "STUBMARK-PROMPTJSON"}
  prompt_plain  userPromptSubmitted prints the bare word

Output: tmp/verify-cli/copilot/<label>/inject/<case>/result.txt. Tab variables unset.
"""
import json
import os
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

CASES = ["post_json", "post_plain", "prompt_json", "prompt_plain"]
CALL = 'STUB:CALL bash {"command": "echo probe-ok", "description": "probe", "mode": "sync"}'


def spec(case):
    event = "postToolUse" if case.startswith("post") else "userPromptSubmitted"
    word = case.replace("_", "").upper()
    if case.endswith("json"):
        body = "cat >/dev/null; printf '%s\\n' '{\"additionalContext\":\"STUBMARK-" + word + "\"}'"
    else:
        body = f"cat >/dev/null; echo STUBMARK-{word}"
    return event, word, body


def run_case(binary, base, case, port, log):
    out = os.path.join(base, case)
    shutil.rmtree(out, ignore_errors=True)
    home = os.path.join(out, "home")
    work = os.path.join(home, "work")
    hooks = os.path.join(home, ".copilot", "hooks")
    os.makedirs(work)
    os.makedirs(hooks)
    subprocess.run(["git", "init", "-q", work], check=False)
    event, word, body = spec(case)
    script = os.path.join(out, "hook.sh")
    with open(script, "w") as f:
        f.write(f"#!/bin/sh\n{body}\n")
    os.chmod(script, 0o755)
    common.write_json(os.path.join(hooks, "probe.json"), {"version": 1, "hooks": {
        event: [{"type": "command", "bash": script, "timeoutSec": 10}]}})
    env = common.clean_environ(common.scratch_env(home, {
        "COPILOT_HOME": f"{home}/.copilot", "COPILOT_AUTO_UPDATE": "false",
        "COPILOT_PROVIDER_BASE_URL": f"http://127.0.0.1:{port}/v1", "COPILOT_PROVIDER_API_KEY": "test",
        "COPILOT_MODEL": "stub"}))
    mark = len(open(log).readlines())
    r = subprocess.run([binary, "-p", CALL, "--allow-all-tools", "--disable-client-telemetry"], cwd=work, env=env,
                       stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=180)
    rows = [json.loads(x) for x in open(log).readlines()[mark:] if x.startswith("{")]
    rows = [x for x in rows if x.get("path", "").endswith("/chat/completions") and x.get("tools")]
    shutil.copy(log, os.path.join(out, "requests.jsonl"))
    verdict = []
    for i, x in enumerate(rows):
        verdict.append(f"request {i}: tool_results={len(x['tool_results'])} marks={x['marks']}")
    first = bool(rows) and f"STUBMARK-{word}" in rows[0]["marks"]
    mid = any(x["tool_results"] and f"STUBMARK-{word}" in x["marks"] for x in rows)
    verdict.append(f"exit {r.returncode}; model requests with tools: {len(rows)}")
    verdict.append("RESULT: " + ("reaches the model beside the prompt (first request)" if first else
                                 "reaches the model mid-turn (after the tool result)" if mid else
                                 "NOT seen by the model"))
    with open(os.path.join(out, "result.txt"), "w") as f:
        f.write("\n".join(verdict) + "\n\n--- stderr\n" + r.stderr[-3000:] + "\n--- stdout\n" + r.stdout[-1500:])
    print(f"== {case}\n" + "\n".join(verdict))


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binary, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    cases = sys.argv[4:] or CASES
    base = common.out_dir("copilot", label, "inject")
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
