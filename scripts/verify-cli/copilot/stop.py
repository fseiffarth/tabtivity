"""What stops a Copilot turn, and what its footer says while background shells wait.

    python3 scripts/verify-cli/copilot/stop.py <label> <copilot-bin> [port] [case ...]
    → tmp/verify-cli/copilot/<label>/stop/<case>_{before,after}@110x40.esc, result.json

The Reader's Stop on a Copilot pane is Ctrl+C (`agentBusy.stopKey`; a lone Esc
mid-turn is ignored, Esc Esc on an idle box opens the rewind picker), offered
only while a busy row is on screen (`agentBusy` `BUSY_HINT`: the footer's
`ctrl+c interrupt`). 1.0.123 stopped printing that hint while only background
shells run (`● Waiting for background shells · 65 B`), so the Stop is gone
there. Cases (default: all):

  ctrlc    Ctrl+C on a running `sleep` tool call: the footer must return to the
           idle one and the session must stay up.
  shells   a prompt sent while a `sleep` runs makes the footer wait for the
           shell. Records whether the footer carries `ctrl+c interrupt`, then
           a Ctrl+C on it: does it stop anything, or only arm the exit hint.
  esc1     one Esc on a `create` approval answers it ("No", the turn goes on).

Offline: BYOK against stub_openai.py, auto-update off, a fresh home per run.
"""
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

SUBMIT_GAP = 0.2
PASTE_START, PASTE_END = "\x1b[200~", "\x1b[201~"


def send(t, text):
    """The Chat's write: Ctrl-A Ctrl-K, one bracketed paste, Enter 200 ms later."""
    writes = ["\x01\x0b", f"{PASTE_START}{text}{PASTE_END}", "\r"]
    for i, w in enumerate(writes):
        subprocess.run(t.T + ["send-keys", "-t", "p", "-H", *[f"{b:02x}" for b in w.encode()]])
        if i + 1 < len(writes):
            time.sleep(SUBMIT_GAP if i + 2 == len(writes) else 0.024)


def footer(t):
    rows = [r for r in t.plain().splitlines() if r.strip()]
    return rows[-1].strip() if rows else ""


def idle(t, secs=40):
    t0 = time.time()
    while time.time() - t0 < secs:
        f = footer(t)
        if "Interactive" in f and "esc" not in f.lower():
            return True
        time.sleep(0.25)
    return False


def until(t, text, secs=20):
    t0 = time.time()
    while time.time() - t0 < secs:
        if text in t.plain():
            return True
        time.sleep(0.2)
    return False


args = sys.argv[1:]
if len(args) < 2:
    sys.exit(__doc__)
label, binp = args[0], args[1]
rest = args[2:]
port = int(rest.pop(0)) if rest and rest[0].isdigit() else 47470
cases = rest or ["ctrlc", "shells", "esc1"]
out = common.out_dir("copilot", label, "stop")
home = common.out_dir("copilot", label, f"h-stop-{int(time.time())}")
work = os.path.join(home, "work")
os.makedirs(work, exist_ok=True)
subprocess.run(["git", "init", "-q", work], check=False)
stub = common.start_stub("stub_openai.py", port, os.path.join(out, f"stub-{int(time.time())}.jsonl"))
if stub.poll() is not None:
    sys.exit(f"the stub did not start on port {port}")
env = common.scratch_env(home, {
    "COPILOT_HOME": f"{home}/.copilot", "COPILOT_AUTO_UPDATE": "false",
    "COPILOT_PROVIDER_BASE_URL": f"http://127.0.0.1:{port}/v1",
    "COPILOT_PROVIDER_API_KEY": "test", "COPILOT_MODEL": "stub",
})
sleep_call = 'STUB:CALL bash {"command": "sleep 12", "description": "wait"}'
create_call = 'STUB:CALL create {"path": "a.txt", "file_text": "hi\\n"}'
result = {}


def start(extra):
    t = common.Tui(out, [binp, "--disable-client-telemetry", *extra], work, env, size=(110, 40))
    t0 = time.time()
    while time.time() - t0 < 60:
        p = t.plain()
        if "trust" in p.lower() and "Yes" in p:
            t.keys("Enter")
            time.sleep(1)
        elif "❯" in p and "Interactive" in p:
            break
        time.sleep(0.2)
    idle(t, 30)
    time.sleep(1)
    return t


try:
    for case in cases:
        # --allow-all-tools: the shell call needs no approval. The approval
        # case runs without it.
        t = start([] if case == "esc1" else ["--allow-all-tools"])
        rec = {}
        try:
            if case in ("ctrlc", "shells"):
                send(t, sleep_call)
                rec["running"] = until(t, "ctrl+c interrupt", 20)
                if case == "shells":
                    send(t, "Reply with the single word QUEUED.")
                    rec["waiting"] = until(t, "Waiting for background shells", 40)
                time.sleep(1)
                t.cap(f"{case}_before")
                rec["footer_before"] = footer(t)
                rec["hint_before"] = "ctrl+c interrupt" in rec["footer_before"]
                t.keys("C-c")
                time.sleep(2)
                t.cap(f"{case}_after")
                rec["footer_after"] = footer(t)
                rec["after_idle"] = "Interactive" in rec["footer_after"]
                rec["alive"] = "❯" in t.plain()
            elif case == "esc1":
                send(t, create_call)
                until(t, "Do you want", 30)
                time.sleep(1)
                t.cap("esc1_before")
                t.keys("Escape")
                time.sleep(3)
                t.cap("esc1_after")
                rec["dialog_gone"] = "Do you want" not in t.plain()
                rec["footer_after"] = footer(t)
        finally:
            t.close()
        result[case] = rec
        print(label, case, json.dumps(rec, ensure_ascii=False), flush=True)
finally:
    stub.terminate()
common.write_json(f"{out}/result.json", result)
