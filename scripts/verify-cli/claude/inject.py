"""Claude: does a hook's output reach the model mid-turn (PostToolUse) and beside a prompt?

    python3 scripts/verify-cli/claude/inject.py <label> <claude-bin> <port> [case ...]

No login, no paid turn: a scratch HOME, `stub_anthropic.py`, and hooks that
print a marker word (`STUBMARK-<WORD>`). A `-p` turn whose prompt is
`STUB:CALL Bash {...}` makes the stub call a tool, so a turn has two model
requests: the prompt's and the one after the tool result. The stub logs every
marker a request carries (history included), so a marker first seen in the
request that holds a tool result was injected mid-turn. This is the evidence
behind `tabs_mcp::NOTICE`'s mid-turn hint (docs/tab_coordination_plan.md,
section 5): the app's hook prints only that fixed sentence.

Cases (default: all):

  post_json    PostToolUse prints `{"hookSpecificOutput": {"hookEventName":
               "PostToolUse", "additionalContext": "STUBMARK-POSTJSON"}}`
  post_plain   PostToolUse prints the bare word (UserPromptSubmit's form)
  prompt_plain UserPromptSubmit prints the bare word (what the app does today)

Output: tmp/verify-cli/claude/<label>/inject/<case>/ (`requests.jsonl` is the
stub's log, `result.txt` the verdict per request). Tab variables are unset.
"""
import json
import os
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

CASES = ["post_json", "post_plain", "prompt_plain"]
BASH = json.dumps({"command": "echo probe-ok", "description": "probe"})


def hook_for(case):
    """(event, shell body) the case registers."""
    if case == "post_json":
        return "PostToolUse", """cat >/dev/null; printf '%s\\n' '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"STUBMARK-POSTJSON"}}'"""
    if case == "post_plain":
        return "PostToolUse", "cat >/dev/null; echo STUBMARK-POSTPLAIN"
    return "UserPromptSubmit", "cat >/dev/null; echo STUBMARK-PROMPTPLAIN"


def run_case(binary, base, case, port, log):
    out = os.path.join(base, case)
    shutil.rmtree(out, ignore_errors=True)
    home = os.path.join(out, "home")
    work = os.path.join(home, "work")
    os.makedirs(os.path.join(home, ".claude"))
    os.makedirs(work)
    event, body = hook_for(case)
    hook = os.path.join(out, "hook.sh")
    with open(hook, "w", newline="\n") as f:
        f.write(f"#!/bin/sh\n{body}\n")
    os.chmod(hook, 0o755)
    common.write_json(os.path.join(home, ".claude", "settings.json"), {
        "hooks": {event: [{"hooks": [{"type": "command", "command": hook}]}]},
        "apiKeyHelper": "echo sk-ant-stub-key"})
    common.write_json(os.path.join(home, ".claude.json"), {
        "hasCompletedOnboarding": True, "theme": "dark", "numStartups": 5,
        "projects": {work: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}}})
    env = common.clean_environ(common.scratch_env(home, {
        "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{port}", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        "DISABLE_AUTOUPDATER": "1", "CLAUDE_CODE_MAX_RETRIES": "0"}))
    for k in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE"):
        env.pop(k, None)
    mark = len(open(log).readlines()) if os.path.exists(log) else 0
    r = subprocess.run([binary, "-p", f"STUB:CALL Bash {BASH}", "--model", "claude-stub",
                        "--allowedTools", "Bash"], cwd=work, env=env, stdin=subprocess.DEVNULL,
                       capture_output=True, text=True, timeout=180)
    rows = [json.loads(line) for line in open(log).readlines()[mark:] if line.startswith("{")]
    rows = [x for x in rows if "path" in x and x["path"].startswith("/v1/messages") and x.get("tools")]
    shutil.copy(log, os.path.join(out, "requests.jsonl"))
    word = hook_for(case)[1].split("STUBMARK-")[1].split('"')[0].split()[0].split("'")[0]
    verdict = []
    for i, x in enumerate(rows):
        seen = f"STUBMARK-{word}" in x["marks"]
        verdict.append(f"request {i}: tool_results={len(x['tool_results'])} marks={x['marks']} -> "
                       f"{'carries' if seen else 'lacks'} STUBMARK-{word}")
    mid = next((i for i, x in enumerate(rows) if x["tool_results"] and f"STUBMARK-{word}" in x["marks"]), None)
    first = bool(rows) and f"STUBMARK-{word}" in rows[0]["marks"]
    verdict.append(f"exit {r.returncode}; model requests with tools: {len(rows)}")
    verdict.append("RESULT: " + ("reaches the model beside the prompt (first request)" if first else
                                 "reaches the model mid-turn (after the tool result)" if mid is not None else
                                 "NOT seen by the model"))
    with open(os.path.join(out, "result.txt"), "w") as f:
        f.write("\n".join(verdict) + "\n\n--- stderr\n" + r.stderr + "\n--- stdout\n" + r.stdout)
    print(f"== {case}\n" + "\n".join(verdict))


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binary, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    cases = sys.argv[4:] or CASES
    base = common.out_dir("claude", label, "inject")
    log = os.path.join(base, "stub.jsonl")
    open(log, "w").close()
    stub = common.start_stub("stub_anthropic.py", port, log)
    try:
        for case in cases:
            run_case(binary, base, case, port, log)
    finally:
        stub.terminate()


if __name__ == "__main__":
    main()
