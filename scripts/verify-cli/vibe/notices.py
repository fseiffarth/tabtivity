"""Mistral Vibe: the screen lines a refused model call leaves, offline.

    python3 scripts/verify-cli/vibe/notices.py <label> <vibe-bin> <port>

Against `stub_openai.py` in a scratch `VIBE_HOME`, sends `STUB:FAIL 402` (billing
refused) and `STUB:FAIL 429` (rate limit) in two sessions and saves each screen
as tmp/verify-cli/vibe/<label>/notices/<status>@110x36.esc for
`parsers/frames.probe.ts`, printing the rows under the prompt: how a notice the
app's usage-limit reader (`src/lib/agents/limitHandoff.ts`) has to match is
prefixed. The plan-allowance notice (3.2.8: "You've used your weekly included
Vibe usage · resets Mon 09:00 UTC.") needs a Mistral account with a plan, so a
stub cannot raise it. The tab variables are unset (common.Tui).
"""
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    out = common.out_dir("vibe", label, "notices")
    stub = common.start_stub("stub_openai.py", port, os.path.join(out, "stub.jsonl"))
    try:
        for status in ("402", "429"):
            home = os.path.join(out, f"h-{status}-{int(time.time())}")
            vibe, work = os.path.join(home, ".vibe"), os.path.join(home, "work")
            for d in (vibe, work):
                os.makedirs(d)
            with open(os.path.join(vibe, "config.toml"), "w") as f:
                f.write(f'active_model = "stub"\n\n[[providers]]\nname = "stub"\napi_base = "http://127.0.0.1:{port}/v1"\n'
                        'api_key_env_var = ""\napi_style = "openai"\nbackend = "generic"\n\n'
                        '[[models]]\nname = "stub"\nprovider = "stub"\nalias = "stub"\ntemperature = 0.2\n'
                        'input_price = 0.0\noutput_price = 0.0\n')
            env = common.scratch_env(home, {"VIBE_HOME": vibe, "VIBE_ENABLE_UPDATE_CHECKS": "false",
                                            "PATH": os.environ.get("PATH", "/usr/bin:/bin")})
            t = common.Tui(out, [binp], work, env, size=(110, 36), keep=30)
            try:
                for _ in range(120):
                    s = t.plain()
                    if "trust" in s.lower() and ("folder" in s.lower() or "directory" in s.lower()):
                        t.keys("Enter")
                    time.sleep(0.5)
                    if ">" in s and "─" in s and "Initializing…" not in s:
                        break
                time.sleep(2)
                t.type(f"STUB:FAIL {status}")
                t.keys("Enter")
                time.sleep(12)
                t.cap(status)
                print(f"--- {status}")
                print("\n".join(l.rstrip() for l in t.plain().splitlines() if l.strip()))
            finally:
                t.close()
    finally:
        stub.terminate()


if __name__ == "__main__":
    main()
