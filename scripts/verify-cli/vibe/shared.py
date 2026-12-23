"""Mistral Vibe: two tabs on the experimental shared app server, offline.

    python3 scripts/verify-cli/vibe/shared.py <label> <vibe-bin> <port>

Vibe can serve the TUIs of one install from one app server
(`experimental_shared_app_server`, off by default, but a remote rollout may
turn it on). The app's per-tab hook reads the tab from its environment, so
this starts two TUIs of one `VIBE_HOME` at once with
`VIBE_EXPERIMENTAL_SHARED_APP_SERVER=1`, each with its own `PROBE_TAB`, and
prints PASS/FAIL for: each prompt's hook sees its own tab's variable, and no
process of this run is left once both windows closed (the app's rule that
nothing outlives a tab). The processes it finds left over are listed and
stopped by pid. Count the `vibe-app-server` lines it prints: two mean the flag
had no effect and each tab served itself (3.2.7 and 3.2.8: "not active yet"),
so the two PASS lines then say nothing about a shared server. Linux only
(`/proc`). The tab variables are unset (common.Tui).
"""
import json
import os
import signal
import subprocess
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402


def processes(home):
    """(pid, args) of every process that carries the scratch `home` in its
    environment or arguments, a detached app server included (Linux)."""
    found, needle = [], home.encode()
    for name in os.listdir("/proc"):
        if not name.isdigit() or int(name) == os.getpid():
            continue
        try:
            with open(f"/proc/{name}/environ", "rb") as f:
                env = f.read()
            with open(f"/proc/{name}/cmdline", "rb") as f:
                args = f.read()
        except OSError:
            continue
        if needle in env or needle in args:
            found.append((int(name), args.replace(b"\0", b" ").decode(errors="replace")))
    return found


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    out = common.out_dir("vibe", label, "shared")
    home = os.path.join(out, f"home-{int(time.time())}")
    vibe, work, seen = os.path.join(home, ".vibe"), os.path.join(home, "work"), os.path.join(home, "seen")
    for d in (vibe, work):
        os.makedirs(d)
    with open(os.path.join(vibe, "config.toml"), "w") as f:
        f.write(f'active_model = "stub"\n\n[[providers]]\nname = "stub"\napi_base = "http://127.0.0.1:{port}/v1"\n'
                'api_key_env_var = ""\napi_style = "openai"\nbackend = "generic"\n\n'
                '[[models]]\nname = "stub"\nprovider = "stub"\nalias = "stub"\ntemperature = 0.2\n'
                'input_price = 0.0\noutput_price = 0.0\n')
    with open(os.path.join(vibe, "hooks.toml"), "w") as f:
        f.write(f'[[hooks]]\nname = "seen"\ntype = "pre_agent"\ncommand = \'echo "$PROBE_TAB" >> "{seen}"\'\n')
    stub = common.start_stub("stub_openai.py", port, os.path.join(out, "stub.jsonl"))
    tabs, results, during = [], [], []
    try:
        for name in ("A", "B"):
            env = common.scratch_env(home, {"VIBE_HOME": vibe, "VIBE_ENABLE_UPDATE_CHECKS": "false",
                                            "VIBE_EXPERIMENTAL_SHARED_APP_SERVER": "1", "PROBE_TAB": name,
                                            "PATH": os.environ.get("PATH", "/usr/bin:/bin")})
            t = common.Tui(common.out_dir("vibe", label, "shared", name), [binp], work, env, size=(110, 36), keep=20)
            tabs.append((name, t))
            for _ in range(120):
                s = t.plain()
                if "trust" in s.lower() and ("folder" in s.lower() or "directory" in s.lower()):
                    t.keys("Enter")
                time.sleep(0.5)
                if ">" in s and "─" in s and "Initializing…" not in s:
                    break
        time.sleep(3)
        for name, t in tabs:
            t.type(f"prompt of tab {name}")
            t.keys("Enter")
            t.wait("stub answer done", 40)
            time.sleep(2)
            t.cap("answered")
        during = processes(home)
    finally:
        for _, t in tabs:
            t.close()
        stub.terminate()
    hooks = open(seen).read().split() if os.path.exists(seen) else []
    print("processes while both ran (tmux and shells left out):")
    for pid, args in during:
        if not args.startswith(("tmux", "bash", "sleep")):
            print(f"  {pid} {args[:160]}")
    results.append(hooks == ["A", "B"])
    print(f"{'PASS' if results[-1] else 'FAIL'}  each prompt's hook sees its own tab's variable  ({hooks})")
    time.sleep(45)
    left = processes(home)
    results.append(not left)
    print(f"{'PASS' if results[-1] else 'FAIL'}  nothing is left 45 s after both windows closed")
    for pid, args in left:
        print(f"  stopping {pid} {args[:200]}")
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    print(f"{sum(results)}/{len(results)} passed")


if __name__ == "__main__":
    main()
