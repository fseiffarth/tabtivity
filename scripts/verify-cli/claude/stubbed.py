"""Run one of the login-needing Claude probes against the Anthropic stub: no login, no paid turn.

    python3 scripts/verify-cli/claude/stubbed.py <port> <script.py> <label> <claude-bin> [args ...]
    python3 scripts/verify-cli/claude/stubbed.py 18771 chat_send.py 2.1.334 tmp/verify-cli/claude/bin-2.1.334/claude
    VERIFY_CLAUDE_PROMPT='STUB:CALL Bash {"command":"python3 -c \\"print(1)\\"","description":"probe"}' \\
        python3 scripts/verify-cli/claude/stubbed.py 18772 prompt.py 2.1.334 <bin> 90

`chat_send.py`, `prompt.py` and `model.py` use the real HOME and the account's login
(small paid turns). This starts `stub_anthropic.py`, makes a scratch HOME
(`tmp/verify-cli/claude/<label>/stubbed-home`: onboarding done, an `apiKeyHelper`,
no credentials, the label's folder trusted) and
runs the sibling script with that HOME and `ANTHROPIC_BASE_URL` in its environment,
which the probe's tmux server hands to Claude. The stub answers any model name. A
prompt that must call a tool carries a `STUB:CALL` line (`prompt.py` reads
`VERIFY_CLAUDE_PROMPT`). Frames land in the usual `<label>/<name>/` folders, so
label a stubbed run `<version>-stub` to keep it beside a real-login run.
"""
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))


def main():
    if len(sys.argv) < 5:
        sys.exit(__doc__)
    port, script, label, binp = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
    home = common.out_dir("claude", label, "stubbed-home")
    os.makedirs(os.path.join(home, ".claude"), exist_ok=True)
    common.write_json(os.path.join(home, ".claude", "settings.json"), {"apiKeyHelper": "echo sk-ant-stub-key"})
    common.write_json(os.path.join(home, ".claude.json"),
                      {"hasCompletedOnboarding": True, "theme": "dark", "numStartups": 5,
                       # The label's folder, so every work dir under it is trusted: the repo's own
                       # settings.local.json would otherwise put a "No, exit" folder question first.
                       "projects": {os.path.dirname(home): {"hasTrustDialogAccepted": True,
                                                            "hasCompletedProjectOnboarding": True}}})
    stub = common.start_stub("stub_anthropic.py", port, os.path.join(home, "stub.jsonl"))
    env = common.clean_environ(common.scratch_env(home, {
        "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{port}",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        "DISABLE_AUTOUPDATER": "1",
        "CLAUDE_CODE_MAX_RETRIES": "0",
    }))
    for k in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE"):
        env.pop(k, None)
    try:
        sys.exit(subprocess.call([sys.executable, os.path.join(HERE, script), label, common.binary(binp), *sys.argv[5:]],
                                 env=env))
    finally:
        stub.terminate()


if __name__ == "__main__":
    main()
