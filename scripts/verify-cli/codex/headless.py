"""Codex without a terminal multiplexer (Windows): hook events and rollout shapes of `codex exec`.

    python3 scripts/verify-cli/codex/headless.py <label> <bin> <port>
    -> tmp/verify-cli/codex/<label>/headless/{events.txt,rollout.txt,stub.jsonl}

For hosts with no tmux (turn_hooks.py's TUI phases cannot run there). One
`codex exec` turn against `stub_openai.py` in a private `CODEX_HOME`, with a
dumping hook (`hookdump.py`) on every event and `--dangerously-bypass-hook-trust`
(probe only): the turn calls a shell tool once (`STUB:CALL`), then answers.
events.txt lists each hook event with the payload's key names; rollout.txt the
(record type, payload type) pairs with their keys. Diff two labels' files.
Covers hook payloads and rollout shapes, not the TUI screens or an approval dialog.
"""
import json
import os
import shutil
import subprocess
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402

EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "PostToolUse",
          "Stop", "SessionEnd"]


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    out = common.out_dir("codex", label, "headless")
    home = os.path.join(out, "home")
    codex, work = os.path.join(home, ".codex"), os.path.join(home, "work")
    if os.path.isdir(home):
        shutil.rmtree(home, onerror=lambda fn, path, _e: (os.chmod(path, 0o700), fn(path)))
    os.makedirs(codex)
    os.makedirs(work)
    subprocess.run(["git", "init", "-q", work], check=True)
    dump = os.path.join(out, "hooks.jsonl")
    if os.path.exists(dump):
        os.remove(dump)
    dumper = os.path.join(common.HERE, "hookdump.py")
    cfg = (f'model = "stub"\nmodel_provider = "stub"\napproval_policy = "never"\n'
           f'sandbox_mode = "read-only"\n\n[model_providers.stub]\nname = "stub"\n'
           f'base_url = "http://127.0.0.1:{port}/v1"\nenv_key = "STUB_API_KEY"\n'
           f'wire_api = "responses"\nrequires_openai_auth = false\nsupports_websockets = false\n'
           f'request_max_retries = 0\nstream_max_retries = 0\n\n'
           f"[projects.'{work}']\ntrust_level = \"trusted\"\n\n")
    for ev in EVENTS:
        # Linux may have no `python`; Windows runs the hook through a shell that finds it.
        python = "python" if os.name == "nt" else sys.executable
        cmd = f'{python} -I {dumper} {dump} {ev}'
        cfg += f"[[hooks.{ev}]]\n\n[[hooks.{ev}.hooks]]\ntype = \"command\"\ncommand = '{cmd}'\ntimeout = 10\n\n"
    with open(os.path.join(codex, "config.toml"), "w") as f:
        f.write(cfg)
    log = os.path.join(out, "stub.jsonl")
    stub = common.start_stub("stub_openai.py", port, log)
    try:
        env = common.clean_environ(common.scratch_env(home, {"CODEX_HOME": codex, "STUB_API_KEY": "stub"}))
        call = 'STUB:CALL exec_command {"cmd": "echo probe"}'
        r = subprocess.run([binp, "--dangerously-bypass-hook-trust", "exec", "--skip-git-repo-check", call],
                           cwd=work, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=120,
                           text=True, encoding="utf-8", errors="replace")
        time.sleep(1)
        rows = []
        if os.path.exists(dump):
            for line in open(dump, encoding="utf-8"):
                v = json.loads(line)
                inp = v.get("input") or {}
                rows.append(f"{v['event']:18} keys={sorted(k for k in inp if k not in ('session_id', 'transcript_path', 'cwd'))}"
                            f" tool={inp.get('tool_name')}")
        with open(os.path.join(out, "events.txt"), "w") as f:
            f.write("\n".join(rows) + "\n")
        shapes = []
        for root, _, files in os.walk(os.path.join(codex, "sessions")):
            for name in sorted(files):
                if name.endswith(".jsonl"):
                    for line in open(os.path.join(root, name), encoding="utf-8"):
                        v = json.loads(line)
                        pay = v.get("payload")
                        kind = pay.get("type", "") if isinstance(pay, dict) else ""
                        keys = sorted(pay) if isinstance(pay, dict) else []
                        shapes.append(f"{v.get('type')} / {kind}: {keys}")
        with open(os.path.join(out, "rollout.txt"), "w") as f:
            f.write("\n".join(shapes) + "\n")
        print(f"exit {r.returncode}; {len(rows)} hook events, {len(shapes)} rollout records")
        print("\n".join(rows))
    finally:
        stub.terminate()


if __name__ == "__main__":
    main()
