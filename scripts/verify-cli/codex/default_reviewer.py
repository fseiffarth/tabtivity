"""Codex: who reviews approvals when the config names no reviewer.

    python3 scripts/verify-cli/codex/default_reviewer.py <label> <bin> <port>
    → tmp/verify-cli/codex/<label>/default_reviewer/{idle,permissions}-<case>@CxR.esc,
      report.txt (the rollout's approval policy, reviewer and sandbox per case)

The default differs only on the built-in `openai` provider (0.180.0: automatic
review in a workspace-write session), so no stub model can show it. Each case
is a private `CODEX_HOME` with a made-up API key and every proxy variable
pointed at `<port>` on loopback, where nothing listens: no request leaves the
machine and the turn fails, after the rollout recorded its `turn_context`.
The session hook reads that record to keep a reviewed request's tab "working"
(checklist §1.2). Cases: no reviewer key, `approvals_reviewer = "user"`,
`"auto_review"`.
"""
import glob
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402

CASES = {"unset": "", "user": 'approvals_reviewer = "user"\n', "auto_review": 'approvals_reviewer = "auto_review"\n'}


def rollout_contexts(codex_home):
    rows = []
    for path in glob.glob(os.path.join(codex_home, "sessions", "**", "rollout-*.jsonl"), recursive=True):
        with open(path, encoding="utf-8") as f:
            for line in f:
                row = json.loads(line)
                if row.get("type") != "turn_context":
                    continue
                p = row.get("payload", {})
                sandbox = p.get("sandbox_policy") or {}
                rows.append({"approval_policy": p.get("approval_policy"),
                             "approvals_reviewer": p.get("approvals_reviewer"),
                             "sandbox": sandbox.get("type") or sandbox.get("mode")})
    return rows


def run(base, binp, port, case, config):
    home = os.path.join(base, f"h-{case}-{int(time.time())}")
    codex_home, work = os.path.join(home, ".codex"), os.path.join(home, "work")
    os.makedirs(codex_home)
    os.makedirs(work)
    subprocess.run(["git", "init", "-q", work], check=True)
    with open(os.path.join(codex_home, "auth.json"), "w") as f:
        json.dump({"auth_mode": "apikey", "OPENAI_API_KEY": "sk-verify-not-a-key"}, f)
    os.chmod(os.path.join(codex_home, "auth.json"), 0o600)
    with open(os.path.join(codex_home, "config.toml"), "w") as f:
        f.write(f"{config}[projects.'{work}']\ntrust_level = \"trusted\"\n")
    env = common.scratch_env(home, {"CODEX_HOME": codex_home, "NO_PROXY": "", "no_proxy": ""})
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
        env[name] = env[name.lower()] = f"http://127.0.0.1:{port}"
    t = common.Tui(base, [binp, "--no-daemon"], work, env, size=(110, 40))
    try:
        if not t.wait("Ask Codex", 40):
            t.cap(f"stuck-{case}")
            return [f"{case}: no composer"]
        time.sleep(2)
        t.cap(f"idle-{case}")
        t.type("hello")
        t.keys("Enter")
        for _ in range(60):
            if rollout_contexts(codex_home):
                break
            time.sleep(0.5)
        t.keys("Escape", pause=1.5)
        t.keys("C-u")
        t.type("/permissions")
        t.keys("Enter", pause=2)
        t.cap(f"permissions-{case}")
        rows = rollout_contexts(codex_home)
        return [f"{case}: {json.dumps(row, sort_keys=True)}" for row in rows[:1]] or [f"{case}: no turn_context"]
    finally:
        t.close()


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    base = common.out_dir("codex", label, "default_reviewer")
    report = []
    for case, config in CASES.items():
        report += run(base, binp, port, case, config)
    with open(os.path.join(base, "report.txt"), "w") as f:
        f.write("\n".join(report) + "\n")
    print("\n".join(report))


if __name__ == "__main__":
    main()
