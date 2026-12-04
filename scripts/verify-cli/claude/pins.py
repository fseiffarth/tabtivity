"""Claude's program pins (2.1.337 `accept-program`) on a PATH shaped like a Tabtivity tab's.

    python3 scripts/verify-cli/claude/pins.py <label> <claude-bin> <port> [off]

From 2.1.337, behind the server flag `tengu_delegated_alpaca` (off unless the
account gets it; never on Windows), Claude stores where PATH found programs
such as git, node, npm, uv, ssh and tmux (`storedPrograms` in `.claude.json`)
and, at a later start, keeps the stored copy or runs none when PATH now finds
one outside /usr/bin, /bin and the sbin dirs ("in case a command put it
there"); `claude accept-program <path>` accepts the new one. A Tabtivity tab's
PATH puts the agent install root's bin dirs (node, npm, uv) ahead of the
system dirs, and those change on an install, an update or a moved root.

The flag is planted in a scratch HOME's `cachedGrowthBookFeatures` (`off`
plants false). Every turn runs against `stub_anthropic.py` with a forced Bash
call. Steps, each one `-p` turn (logs under `tmp/verify-cli/claude/<label>/pins[-off]/`):
  first    PATH = root/bin:/usr/bin:/bin, root/bin holds `node`; `uv` nowhere.
  added    `uv` installed into root/bin (Manage CLIs installs a runtime).
  moved    `node` now in root2/bin ahead of root/bin (the root moved).
  accepted `claude accept-program root2/bin/node`, then the same turn.
Each step records what the Bash tool's commands printed (the stub's log of
the tool result), Claude's stderr and `storedPrograms`.
"""
import json
import os
import stat
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

FLAG = "tengu_delegated_alpaca"
CMD = "node; uv; command -v node uv git; echo pins-done"


def fake(path, word):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(f"#!/bin/sh\necho {word}\n")
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def tool_results(log, since):
    """The Bash tool results the stub saw in requests after line `since`."""
    out = []
    with open(log) as f:
        lines = f.readlines()
    for line in lines[since:]:
        if "pins-done" in line or "tool_result" in line:
            out.append(line.strip()[:1500])
    return out, len(lines)


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    flag_on = not (len(sys.argv) > 4 and sys.argv[4] == "off")
    base = common.out_dir("claude", label, "pins" if flag_on else "pins-off")
    run_dir = os.path.join(base, f"run-{int(time.time())}")
    home, work = os.path.join(run_dir, "home"), os.path.join(run_dir, "work")
    root, root2 = os.path.join(run_dir, "root", "bin"), os.path.join(run_dir, "root2", "bin")
    os.makedirs(os.path.join(home, ".claude"))
    os.makedirs(work)
    common.write_json(os.path.join(home, ".claude", "settings.json"), {"apiKeyHelper": "echo sk-ant-stub-key"})
    common.write_json(os.path.join(home, ".claude.json"),
                      {"hasCompletedOnboarding": True, "theme": "dark", "numStartups": 5,
                       "cachedGrowthBookFeatures": {FLAG: flag_on},
                       "projects": {work: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}}})
    fake(os.path.join(root, "node"), "node-from-root")
    log = os.path.join(run_dir, "stub.jsonl")
    stub = common.start_stub("stub_anthropic.py", port, log)
    env = common.clean_environ(common.scratch_env(home, {
        "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{port}",
        "DISABLE_AUTOUPDATER": "1",
        "CLAUDE_CODE_MAX_RETRIES": "0",
    }))
    for k in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE"):
        env.pop(k, None)
    prompt = "STUB:CALL Bash " + json.dumps({"command": CMD, "description": "pins probe"})
    seen = 0
    report = []

    def turn(step, path):
        nonlocal seen
        e = dict(env, PATH=path)
        r = subprocess.run([binp, "-p", "--allowedTools", "Bash", "--output-format", "json", prompt],
                           cwd=work, env=e, capture_output=True, text=True, timeout=180, stdin=subprocess.DEVNULL)
        res, seen = tool_results(log, seen)
        with open(os.path.join(home, ".claude.json")) as f:
            cfg = json.load(f)
        entry = {"step": step, "exit": r.returncode, "stderr": r.stderr.strip()[-2000:],
                 "tool": res, "storedPrograms": cfg.get("storedPrograms"),
                 "flag_cached": (cfg.get("cachedGrowthBookFeatures") or {}).get(FLAG)}
        report.append(entry)
        print(json.dumps(entry, indent=1))

    try:
        sysp = "/usr/bin:/bin"
        turn("first", f"{root}:{sysp}")
        fake(os.path.join(root, "uv"), "uv-from-root")
        turn("added", f"{root}:{sysp}")
        fake(os.path.join(root2, "node"), "node-from-root2")
        turn("moved", f"{root2}:{root}:{sysp}")
        a = subprocess.run([binp, "accept-program", os.path.join(root2, "node")], cwd=work,
                           env=dict(env, PATH=f"{root2}:{root}:{sysp}"), capture_output=True, text=True, timeout=60)
        print("accept-program:", a.returncode, a.stdout.strip(), a.stderr.strip())
        report.append({"step": "accept-program", "exit": a.returncode, "out": a.stdout.strip(), "err": a.stderr.strip()})
        turn("accepted", f"{root2}:{root}:{sysp}")
    finally:
        stub.terminate()
        common.write_json(os.path.join(run_dir, "report.json"), report)
    print("report:", os.path.join(run_dir, "report.json"))


if __name__ == "__main__":
    main()
