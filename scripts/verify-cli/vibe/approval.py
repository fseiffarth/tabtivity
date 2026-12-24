"""Mistral Vibe: the shell approval dialog, with and without the call's `description`.

    python3 scripts/verify-cli/vibe/approval.py <label> <vibe-bin> <port>

Offline, against `stub_openai.py` in a scratch `VIBE_HOME`. Forces two `bash`
calls (`STUB:CALL bash {...}`), one with only a `command` and one that also
names a `description` (3.2.7 shows "the agent's short description above the
command" in a shell approval), and saves the open dialog of each as
tmp/verify-cli/vibe/<label>/approval/<case>-open (the 110x36 `.esc` frame) for
`parsers/frames.probe.ts` (the decision lamp must read both as a decision).
Prints the dialog rows of each. The tab variables are unset (common.Tui).
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    out = common.out_dir("vibe", label, "approval")
    home = os.path.join(out, f"home-{int(time.time())}")
    vibe, work = os.path.join(home, ".vibe"), os.path.join(home, "work")
    for d in (vibe, work):
        os.makedirs(d)
    with open(os.path.join(vibe, "config.toml"), "w") as f:
        f.write(f'active_model = "stub"\n\n[[providers]]\nname = "stub"\napi_base = "http://127.0.0.1:{port}/v1"\n'
                'api_key_env_var = ""\napi_style = "openai"\nbackend = "generic"\n\n'
                '[[models]]\nname = "stub"\nprovider = "stub"\nalias = "stub"\ntemperature = 0.2\n'
                'input_price = 0.0\noutput_price = 0.0\n')
    env = common.scratch_env(home, {"VIBE_HOME": vibe, "VIBE_ENABLE_UPDATE_CHECKS": "false", "PATH": os.environ.get("PATH", "/usr/bin:/bin")})
    stub = common.start_stub("stub_openai.py", port, os.path.join(out, "stub.jsonl"))
    t = common.Tui(out, [binp], work, env, size=(110, 36))
    try:
        for _ in range(60):
            s = t.plain()
            if ">" in s and "─" in s:
                break
            time.sleep(0.5)
        time.sleep(3)
        cases = {
            "plain": {"command": "touch plain.txt"},
            "described": {"command": "touch described.txt", "description": "Create the marker file"},
            # 3.2.9 checks git commands that can read a sensitive file (`git show HEAD:.env`).
            "gitsecret": {"command": "git show HEAD:.env"},
        }
        for name, args in cases.items():
            t.type(f"STUB:CALL bash {json.dumps(args)}")
            t.keys("Enter")
            time.sleep(8)
            t.cap(f"{name}-open")
            print(f"--- {name}")
            print("\n".join(l for l in t.plain().splitlines() if l.strip())[-900:])
            t.keys("Escape")
            time.sleep(4)
    finally:
        t.close()
        stub.terminate()


if __name__ == "__main__":
    main()
