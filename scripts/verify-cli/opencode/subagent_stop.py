"""What the Chat's subagent Stop relies on in OpenCode's full TUI.

    python3 scripts/verify-cli/opencode/subagent_stop.py <label> <bin> <port> [case ...]
    → tmp/verify-cli/opencode/<label>/subagent-stop/{<case>_*.esc,stub-<case>.jsonl,result.json}

The main turn spawns subagents through the stub (`subagent`, 1.x `task`),
each held by a `sleep` shell call, and the cases read
(`mobile-web/src/terminal/openCodeSubagents.ts`, `opencode_store::session_busy`):

  `background` the main turn ends while its subagents work on (`↓ N subagents`
               in the footer, no `esc interrupt`), and each child session's
               `time_busy` is set with no `time_idle`;
  `panel`      ctrl+x ↓ opens `Subagents  Shell  Terminals` on Terminals, two
               ← reach Subagents, which lists `General: child1` over
               `General: child0` (newest first), the top row selected (bold on
               the selection colour);
  `stop`       ↓ then ctrl+d interrupts the second row only: its session
               stores `idle_outcome` `interrupted`, the other stays busy, and
               after Esc a reopened panel selects the top row again;
  `escape`     Esc Esc on a busy main turn stops that turn, not its subagents;
  `retry`      a turn whose model call fails (HTTP 500) keeps `time_busy`
               without `time_idle` while OpenCode retries;
  `mini`       `mini`'s ↓ opens `Select subagent`, where ctrl+d stops nothing;
  `walk`       the app's own walk (`stopOpenCodeSubagent`, run by
               `scripts/verify-cli/parsers/subagentStop.probe.ts` over this
               tmux server) stops `child0`, the second row, and only it.

Run it from a tab that is not OpenCode, or with `OPENCODE*` and the app's
`*_OPENCODE_SESSION` unset (see chat_send.py).
"""
import json
import os
import sqlite3
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oc  # noqa: E402
from oc import common  # noqa: E402

RESET = "\x05\x15\x7f" * 32 + "\x01\x0b"
PASTE = ("\x1b[200~", "\x1b[201~")
CASES = ["background", "panel", "stop", "escape", "retry", "mini", "walk"]
SELECTED = "\x1b[48;2;35;52;75m"

label, binp, port, cases = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4:] or CASES
out = common.out_dir("opencode", label, "subagent-stop")


def hold(word, secs=60):
    return "STUB:CALL bash " + json.dumps({"command": f"sleep {secs}", "description": word})


def spawn(*holds, tail=None):
    """The main prompt: one subagent per hold, then `tail` (a call of the
    main turn's own) — `STUB:SEQ` makes one call a step."""
    calls = ["subagent " + json.dumps({"description": f"child{i}", "prompt": h, "agent": "general"}) for i, h in enumerate(holds)]
    if tail:
        calls.append(tail)
    return ("STUB:SEQ " if len(calls) > 1 else "STUB:CALL ") + " ;; ".join(calls)


def selected(frame):
    """The panel rows drawn on the selection colour, bold."""
    return [line.split("\x1b[1m", 1)[1].split("\x1b", 1)[0] for line in frame.split("\n") if SELECTED in line and "\x1b[1m" in line]


def run_case(case):
    home = common.out_dir("opencode", label, f"h-substop-{case}")
    work = common.out_dir("opencode", label, f"h-substop-{case}", "work")
    env, _live = oc.home_env(home, oc.stub_config(port, permission={"bash": "allow", "*": "allow"}))
    log = os.path.join(out, f"stub-{case}.jsonl")
    if os.path.exists(log):
        os.remove(log)
    stub = common.start_stub("stub_openai.py", port, log)
    args = ["mini", "--model", "ollama/stub", "--standalone"] if case == "mini" else ["--standalone"]
    t = common.Tui(out, [binp, *args], work, env)
    db = os.path.join(home, ".local", "share", "opencode", "opencode.db")

    def sessions():
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        rows = conn.execute("SELECT title, time_busy, time_idle, idle_outcome FROM session_v2 ORDER BY time_created").fetchall()
        return [{"title": r[0], "busy": r[1] is not None and (r[2] is None or r[2] < r[1]), "outcome": r[3]} for r in rows]

    def send(text):
        for w in [RESET, PASTE[0] + text + PASTE[1], "\r"]:
            subprocess.run(t.T + ["send-keys", "-t", "p", "-H", *[f"{b:02x}" for b in w.encode()]])
            time.sleep(0.25)

    def panel():
        t.keys("C-x", "Down", pause=1.0)
        t.cap(f"{case}_opened")
        first = t.plain()
        t.keys("Left", pause=0.7)
        t.keys("Left", pause=1.0)
        return first, t.cap(f"{case}_subagents"), t.plain()

    result = {}
    try:
        t.wait("stub", 30)
        time.sleep(3)
        if case == "retry":
            send("STUB:FAIL 500")
            time.sleep(8)
            t.cap("retry")
            result["retrying_row"] = "Retrying" in t.plain()
            result["sessions"] = sessions()
            return result
        if case == "escape":
            send(spawn(hold("holdA"), tail='bash {"command":"sleep 30","description":"mainhold"}'))
            time.sleep(8)
            result["main_busy_row"] = "esc interrupt" in t.plain()
            t.keys("Escape", pause=0.7)
            t.keys("Escape", pause=3.0)
            t.cap("escape_after")
            result["sessions"] = sessions()
            return result
        send(spawn(hold("holdA"), hold("holdB")))
        time.sleep(8)
        t.cap(f"{case}_main")
        screen = t.plain()
        if case == "mini":
            t.keys("Down", pause=1.5)
            t.cap("mini_picker")
            picker = t.plain()
            t.keys("C-d", pause=2.0)
            result["picker"] = "Select subagent" in picker
            result["sessions"] = sessions()
            t.keys("Escape", pause=0.7)
            return result
        if case == "walk":
            done = os.path.join(out, "walk.json")
            env_walk = dict(os.environ, VERIFY_TMUX_SOCK=t.sock, VERIFY_TARGET="child0", VERIFY_RESULT=done)
            run = subprocess.run([os.path.join(common.ROOT, "node_modules", ".bin", "vitest"), "run", "--config",
                                  os.path.join(common.ROOT, "scripts", "verify-cli", "parsers", "vitest.config.mts"), "subagentStop"],
                                 cwd=common.ROOT, env=env_walk, capture_output=True, text=True)
            result["walk"] = json.load(open(done))["result"] if os.path.exists(done) else run.stdout[-800:]
            time.sleep(1.5)
            result["sessions_after"] = sessions()
            result["panel_closed"] = "Subagents  Shell  Terminals" not in t.plain()
            return result
        result["footer_subagents"] = "↓ 2 subagents" in screen
        result["main_busy_row"] = "esc interrupt" in screen
        result["sessions"] = sessions()
        if case == "background":
            return result
        opened, listed, plain = panel()
        result["opens_on_terminals"] = "+ New terminal" in opened
        result["rows"] = [line.strip(" ┃") for line in t.plain().split("\n") if "General: child" in line]
        result["hint"] = "interrupt ctrl+d" in plain and "show inactive ctrl+a" in plain
        result["selected_on_open"] = selected(listed)
        if case == "panel":
            t.keys("Escape", pause=0.7)
            return result
        t.keys("Down", pause=0.7)
        result["selected_after_down"] = selected(t.cap("stop_down"))
        t.keys("C-d", pause=2.5)
        result["rows_after"] = [line.strip(" ┃") for line in t.plain().split("\n") if "General: child" in line]
        result["sessions_after"] = sessions()
        t.keys("Escape", pause=1.0)
        _opened, again, _plain = panel()
        result["selected_on_reopen"] = selected(again)
        t.keys("Escape", pause=0.7)
        return result
    finally:
        time.sleep(0.3)
        t.close()
        stub.terminate()


results = {case: run_case(case) for case in cases}
common.write_json(os.path.join(out, "result.json"), results)
print(json.dumps(results, indent=1))
