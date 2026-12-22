"""Antigravity: does a `PreInvocation` hook's `injectSteps` reach the model mid-turn?

    python3 scripts/verify-cli/antigravity/inject.py <label> <bin> <port>
    -> tmp/verify-cli/antigravity/<label>/inject/ (result.txt, stub.jsonl, hook.log)

NOT RUN YET (docs/tab_coordination_handoff.md): <bin> must be a copy in a
read-only directory with AGY_CLI_DISABLE_AUTO_UPDATE=true (agy.py says why), and
no copy of an installed binary was made for it.

Offline, as `headless.py`: a scratch home, `stub_gemini.py` (dummy key),
a user hook on `PreInvocation` that prints
{"injectSteps":[{"systemMessage":{"systemMessage":"STUBMARK-PRE"}}]} and a `-p`
turn whose prompt is `STUB:CALL run_command {...}`, so a turn has two model
requests: the prompt's and the one after the tool result. `PreInvocation` fires
before every model call, so a mark that is in the second request and was
printed by the hook's *second* run (the hook prints a different word each time)
was injected mid-turn. The stub logs every `STUBMARK-<WORD>` per request.
"""
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

CALL = 'STUB:CALL run_command {"CommandLine": "echo probe-ok", "Cwd": "."}'


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    out = common.out_dir("antigravity", label, "inject")
    home = os.path.join(out, "home")
    work = os.path.join(home, "work")
    os.makedirs(work, exist_ok=True)
    cfg = os.path.join(home, ".gemini", "antigravity-cli")
    os.makedirs(cfg, exist_ok=True)
    common.write_json(os.path.join(cfg, "settings.json"), {"modelProvider": "gemini"})
    hook = os.path.join(out, "hook.sh")
    count = os.path.join(out, "count")
    # A different word per call: the Nth model call carries words 1..N.
    with open(hook, "w") as f:
        f.write(f"#!/bin/sh\ncat >/dev/null\nn=$(cat '{count}' 2>/dev/null || echo 0); n=$((n + 1)); printf '%s' $n > '{count}'\n"
                "printf '%s\\n' \"{\\\"injectSteps\\\":[{\\\"systemMessage\\\":{\\\"systemMessage\\\":\\\"STUBMARK-PRE$n\\\"}}]}\"\n")
    os.chmod(hook, 0o755)
    os.makedirs(os.path.join(home, ".gemini", "config"), exist_ok=True)
    common.write_json(os.path.join(home, ".gemini", "config", "hooks.json"),
                      {"probe": {"PreInvocation": [{"type": "command", "command": f"{hook} PreInvocation"}]}})
    log = os.path.join(out, "stub.jsonl")
    open(log, "w").close()
    stub = common.start_stub("stub_gemini.py", port, log)
    env = common.clean_environ(common.scratch_env(home, {
        "AGY_CLI_DISABLE_AUTO_UPDATE": "true", "GEMINI_API_KEY": "dummy",
        "GOOGLE_GEMINI_BASE_URL": f"http://127.0.0.1:{port}"}))
    try:
        r = subprocess.run([binp, "-p", CALL, "--dangerously-skip-permissions"], cwd=work, env=env,
                           stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=180)
    finally:
        stub.terminate()
    rows = [json.loads(x) for x in open(log) if x.startswith("{") and '"POST"' in x]
    lines = [f"request {i}: call={x.get('call')} marks={x['marks']}" for i, x in enumerate(rows)]
    seen_by_last = bool(rows) and any(m != "STUBMARK-PRE1" for m in rows[-1]["marks"])
    lines.append(f"exit {r.returncode}; model requests: {len(rows)}")
    lines.append("RESULT: " + ("PreInvocation output injected on a later model call (mid-turn)" if seen_by_last
                               else "no mid-turn injection seen"))
    with open(os.path.join(out, "result.txt"), "w") as f:
        f.write("\n".join(lines) + "\n\n--- stderr\n" + r.stderr[-3000:] + "\n--- stdout\n" + r.stdout[-1500:])
    print("\n".join(lines))


if __name__ == "__main__":
    main()
