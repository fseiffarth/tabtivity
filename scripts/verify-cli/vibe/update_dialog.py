"""Mistral Vibe: the "new release" dialog a restored tab must not open on, offline.

    python3 scripts/verify-cli/vibe/update_dialog.py <label> <vibe-bin> <port>

Plays a scratch `VIBE_HOME`: a first start (which writes
`ui_startup_config.json`, where the dialog reads the setting from), then a
second one after `cache.toml` learnt of a newer release (9.9.9), once with
`VIBE_ENABLE_UPDATE_CHECKS=false` as the fence sets it and once without. Prints
PASS/FAIL: with the variable the second start shows no dialog; without it the
dialog shows (else the probe's cache no longer triggers it, and the first line
proves nothing). The tab variables are unset (common.Tui).
"""
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402

DIALOG = "new Vibe release is available"


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    out = common.out_dir("vibe", label, "update_dialog")
    stub = common.start_stub("stub_openai.py", port, os.path.join(out, "stub.jsonl"))
    results = []
    try:
        for case, extra in (("off", {"VIBE_ENABLE_UPDATE_CHECKS": "false"}), ("on", {})):
            home = os.path.join(out, f"h-{case}-{int(time.time())}")
            vibe, work = os.path.join(home, ".vibe"), os.path.join(home, "work")
            for d in (vibe, work):
                os.makedirs(d)
            with open(os.path.join(vibe, "config.toml"), "w") as f:
                f.write(f'active_model = "stub"\n\n[[providers]]\nname = "stub"\napi_base = "http://127.0.0.1:{port}/v1"\n'
                        'api_key_env_var = ""\napi_style = "openai"\nbackend = "generic"\n\n'
                        '[[models]]\nname = "stub"\nprovider = "stub"\nalias = "stub"\ntemperature = 0.2\n'
                        'input_price = 0.0\noutput_price = 0.0\n')
            env = common.scratch_env(home, {"VIBE_HOME": vibe, "PATH": os.environ.get("PATH", "/usr/bin:/bin"), **extra})
            for start in ("first", "second"):
                if start == "second":
                    with open(os.path.join(vibe, "cache.toml"), "w") as f:
                        f.write(f'[update_cache]\nlatest_version = "9.9.9"\nstored_at_timestamp = {int(time.time())}\n')
                t = common.Tui(common.out_dir("vibe", label, "update_dialog", case), [binp], work, env,
                               size=(110, 36), keep=20)
                try:
                    for _ in range(60):
                        s = t.plain()
                        if DIALOG in s or (">" in s and "─" in s and "Initializing…" not in s):
                            break
                        time.sleep(0.5)
                    time.sleep(6)
                    t.cap(start)
                    shown = DIALOG in t.plain()
                finally:
                    t.close()
                    time.sleep(1)
                print(f"{case} {start}: dialog {'shown' if shown else 'not shown'}")
            results.append(shown == (case == "on"))
            print(f"{'PASS' if results[-1] else 'FAIL'}  update checks {case}: the second start "
                  f"{'shows' if case == 'on' else 'shows no'} dialog")
    finally:
        stub.terminate()
    print(f"{sum(results)}/{len(results)} passed")


if __name__ == "__main__":
    main()
