"""Codex: prompts sent while a turn works — where Tab and Enter put them, what
takes them back, and what sends them into the running turn.

    python3 scripts/verify-cli/codex/queue.py <label> <bin> <port> [model] [case...]

Offline, as `async_question.py` (private `CODEX_HOME`, the stub provider). The
turn is held by a shell command of 25 s, then one of 6 s (`ask`: the GPT-6
family's `clock.sleep`), so the next tool call is a while off. Cases, each on a fresh Codex:
  chat    the chat's own writes (Tab, then Enter 200 ms later), two prompts
  tab     Tab alone, two prompts
  enter   Enter alone, two prompts (the steer list)
  steer   two queued with the chat's writes, taken back (shift+left) and sent
          with Enter, newest first
  esc     two queued with the chat's writes, then Esc and Enter (the stop)
  ask     an async question waiting, then the chat's writes
  askback   the same, both taken back and the box emptied, then shift+left again
  asksteer  the same, both taken back and typed again with Enter, then shift+left
Frames: tmp/verify-cli/codex/<label>/queue/<case>-<step>@CxR.esc; what the
model was sent, and when, in `turns.txt` (`<case>: seconds kind text`).
"""
import datetime
import glob
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402
from async_question import FREE_QUESTION  # noqa: E402
from turn_hooks import Home, offered, settle  # noqa: E402

CASES = ["chat", "tab", "enter", "steer", "esc", "ask", "askback", "asksteer"]
PROMPTS = ["first queued words", "second queued words"]


def records(home):
    """The rollout's user messages and turn marks, seconds from its start."""
    out, start = [], None
    for path in glob.glob(os.path.join(home.codex, "sessions", "**", "*.jsonl"), recursive=True):
        for line in open(path):
            rec = json.loads(line)
            stamp = datetime.datetime.fromisoformat(rec["timestamp"].replace("Z", "+00:00")).timestamp()
            start = start or stamp
            p = rec.get("payload", {})
            if p.get("type") == "message" and p.get("role") == "user":
                text = " ".join(c.get("text", "") for c in p.get("content", []))
                if text.startswith("<environment") or "AGENTS" in text[:40]:
                    continue
                out.append(f"{stamp - start:6.1f} user {text[:90]!r}")
            elif p.get("type") in ("task_started", "task_complete", "turn_aborted", "function_call_output", "custom_tool_call_output"):
                out.append(f"{stamp - start:6.1f} {p['type']} {str(p.get('output', ''))[:60]!r}")
    return out


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    rest = sys.argv[4:]
    model = rest.pop(0) if rest and rest[0] not in CASES else "stub"
    base = common.out_dir("codex", label, "queue")
    log = os.path.join(base, "stub.jsonl")
    if os.path.exists(log):
        os.remove(log)
    stub = common.start_stub("stub_openai.py", port, log)
    report = []
    try:
        for case in rest or CASES:
            home = Home(base, port)
            home.write(os.path.join(base, "dump"), [], [])
            with open(home.config) as f:
                cfg = f.read().replace('model = "stub"', f'model = "{"gpt-6.1-sol" if case.startswith("ask") else model}"', 1)
            with open(home.config, "w") as f:
                f.write(cfg)
            t = common.Tui(base, [binp, "--no-daemon", "--yolo"], home.work, home.env(), size=(110, 40))
            try:
                settle(t)
                t.type("hello")
                t.keys("Enter")
                t.wait("stub answer done", 20)
                time.sleep(2)
                tools = offered(log)
                if case.startswith("ask"):
                    ask = next((x for x in sorted(tools) if x.endswith("request_user_input_async")), None)
                    steps = [f"{ask} {json.dumps(FREE_QUESTION)}", f"clock.sleep {json.dumps({'duration_ms': 30000})}"]
                else:
                    tool = "exec_command" if "exec_command" in tools else "shell"
                    hold = lambda n: {"cmd": f"sleep {n}", "yield_time_ms": 30000} if tool == "exec_command" else {"command": ["sleep", str(n)]}  # noqa: E731
                    steps = [f"{tool} {json.dumps(hold(25))}", f"{tool} {json.dumps(hold(6))}"]
                t.type("STUB:SEQ " + " ;; ".join(steps))
                t.keys("Enter")
                if not t.wait("esc to interrupt", 8):
                    t.keys("Enter")
                time.sleep(4)
                t.cap(f"{case}-working")
                for i, prompt in enumerate(PROMPTS):
                    t.type(prompt)
                    if case != "enter":
                        t.keys("Tab", pause=0.2)
                        t.cap(f"{case}-tab{i + 1}")
                    if case != "tab":
                        t.keys("Enter", pause=0.2)
                    time.sleep(1)
                    t.cap(f"{case}-sent{i + 1}")
                if case == "steer":
                    for i in range(len(PROMPTS)):
                        t.keys("S-Left", pause=0.8)
                        t.cap(f"steer-back{i + 1}")
                        t.keys("Enter", pause=0.8)
                        t.cap(f"steer-entered{i + 1}")
                if case in ("askback", "asksteer"):
                    for i in range(len(PROMPTS)):
                        t.keys("S-Left", pause=0.8)
                        t.keys("C-u", pause=0.4)
                        t.cap(f"{case}-emptied{i + 1}")
                    if case == "asksteer":
                        for i, prompt in enumerate(PROMPTS):
                            t.type(prompt)
                            t.keys("Enter", pause=0.3)
                            t.cap(f"{case}-steered{i + 1}")
                        time.sleep(2)
                        t.cap(f"{case}-settled")
                    t.keys("S-Left", pause=1)
                    t.cap(f"{case}-question")
                    t.type("190 and 85 mm")
                    time.sleep(0.5)
                    t.keys("Enter", pause=1)
                    t.cap(f"{case}-typed")
                if case == "esc":
                    t.keys("Escape", pause=1.5)
                    t.cap("esc-stopped")
                    t.keys("Enter", pause=1.5)
                    t.cap("esc-entered")
                for step in range(4):
                    time.sleep(9)
                    t.cap(f"{case}-late{step}")
                t.keys("C-c")
                time.sleep(0.5)
                t.keys("C-c")
                time.sleep(2)
            finally:
                t.close()
            report += [f"{case}: {row}" for row in records(home)]
    finally:
        stub.terminate()
    with open(os.path.join(base, "turns.txt"), "w") as f:
        f.write("\n".join(report) + "\n")
    print("\n".join(report))


if __name__ == "__main__":
    main()
