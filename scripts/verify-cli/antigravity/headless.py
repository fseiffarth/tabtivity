"""Antigravity without a tmux (Windows): the headless surface and the app's hook, offline.

    python scripts/verify-cli/antigravity/headless.py <label> <bin> <port>
    -> tmp/verify-cli/antigravity/<label>/headless/ (one file per command, stub.jsonl, hook.log)

Runs `models`, `usage`, `login --status`, `login --no-browser`, then through
stub_gemini.py (a dummy key, GOOGLE_GEMINI_BASE_URL) a `-p` turn and a
`--continue -p` turn with the app's PowerShell hook (src-tauri hook.ps1 shape,
rebuilt here only as a dumper) and a user hook of every event dumping its stdin.
Prints, per event, the payload keys in order, the conversation id's reuse and the
turn record. Compare two labels with `diff -ru`. <bin> must be a read-only copy
with AGY_CLI_DISABLE_AUTO_UPDATE=true (agy.py says why); `models` and `usage`
still spawn a detached updater on Windows, so run them on a held copy.
"""
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

EVENTS = ("SessionStart", "PreInvocation", "Stop")


def main():
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    out = common.out_dir("antigravity", label, "headless")
    home = os.path.join(out, "home")
    work = os.path.join(home, "work")
    os.makedirs(work, exist_ok=True)
    cfg = os.path.join(home, ".gemini", "antigravity-cli")
    os.makedirs(cfg, exist_ok=True)
    common.write_json(os.path.join(cfg, "settings.json"), {"modelProvider": "gemini"})
    dump = os.path.join(out, "dump.ps1")
    log = os.path.join(out, "hook.log").replace("\\", "/")
    with open(dump, "w") as f:
        f.write(f"$e = [string]$args[0]; $b = [Console]::In.ReadToEnd()\n"
                f"Add-Content -LiteralPath '{log}' -Value (\"$e `t\" + $b)\nexit 0\n")
    hooks = {"probe": {e: [{"type": "command", "command":
             f'powershell -NoProfile -ExecutionPolicy Bypass -File "{dump.replace(chr(92), "/")}" {e}'}] for e in EVENTS}}
    os.makedirs(os.path.join(home, ".gemini", "config"), exist_ok=True)
    common.write_json(os.path.join(home, ".gemini", "config", "hooks.json"), hooks)
    stub = common.start_stub("stub_gemini.py", port, os.path.join(out, "stub.jsonl"))
    env = common.clean_environ(common.scratch_env(home, {
        "AGY_CLI_DISABLE_AUTO_UPDATE": "true", "GEMINI_API_KEY": "dummy",
        "GOOGLE_GEMINI_BASE_URL": f"http://127.0.0.1:{port}"}))

    def run(name, *args):
        r = subprocess.run([binp, *args], cwd=work, env=env, capture_output=True, text=True,
                           stdin=subprocess.DEVNULL, timeout=120)
        with open(os.path.join(out, name + ".txt"), "w", encoding="utf-8") as f:
            f.write(f"exit {r.returncode}\n--- stdout\n{r.stdout}\n--- stderr\n{r.stderr}\n")
        print(name, "exit", r.returncode)

    try:
        run("version", "--version")
        run("login-status", "login", "--status")
        run("login-nobrowser", "login", "--no-browser")
        run("turn1", "-p", "say hi")
        run("turn1-json", "-p", "say hi json", "--output-format", "json")
        run("turn2-continue", "--continue", "-p", "again")
        run("models", "models")
        run("usage", "usage")
    finally:
        stub.terminate()
    if os.path.exists(log):
        for line in open(log, encoding="utf-16" if open(log, "rb").read(2) in (b"\xff\xfe", b"\xfe\xff") else "utf-8-sig"):
            ev, _, body = line.partition("\t")
            try:
                keys = list(json.loads(body))
            except ValueError:
                keys = ["<not json>"]
            print(ev.strip(), keys)


main()
