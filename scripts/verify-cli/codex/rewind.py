"""Codex: back to an earlier prompt with the app's own walk, and what the
rollouts hold after it.

    python3 scripts/verify-cli/codex/rewind.py <label> <bin> <port> [cols] [case...]

Offline, as `turn_hooks.py` (private `CODEX_HOME`, the stub provider). Each
case is a fresh Codex: a few prompts, the walk (`rewind_walk.mjs` bundles
mobile-web/src/terminal/rewind/codex.ts) back to one of them, then the edited
prompt. Cases:
  twins    three prompts with the same words, back to the middle one
  newest   the newest prompt
  first    the first prompt of the session
  multi    a prompt of three lines, one of them blank
  long     a prompt that wraps
  tall     a prompt of more lines than the pane has
  far      a prompt 14 back
  slash    /status, `!echo` and /compact between the prompts
  file     a file written after the prompt: must stay
  resume   the session closed, `codex resume`d, then back twice in a row
  missing  words no prompt has: the walk must leave everything as it was
  steer    a prompt steered into a turn: Codex refuses it
  legacy   a thread begun before paginated history (rewritten): refused too
  busy     a turn at work: no key may go
  draft    words in the box: no key may go
  inline   `--no-alt-screen`: not offered
Prints per case the walk's answer, the prompts the thread then holds (its
rollouts put together by `history_base`) and what is wrong. The keys with the
screen each met: tmp/verify-cli/codex/<label>/rewind-<cols>/<case>-<cols>.jsonl.
"""
import glob
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402
from turn_hooks import Home, settle  # noqa: E402

EVENTS = ["SessionStart", "UserPromptSubmit", "Stop"]
LONG = ("a longer prompt with enough words in it that it wraps at least once on every width tried here, "
        "which the browser draws in full and the input box may not")
TALL = "\n".join(f"tall row {n}" for n in range(1, 34))
MULTI = "line one\n\nline three"
WRITES = 'STUB:CALL exec_command {"cmd":"echo made > kept.txt"}'
SLEEPS = 'STUB:CALL exec_command {"cmd":"sleep 8"}'
# case: prompts, index of the target, expected answer
CASES = {
    "twins": (["alpha", "same words", "same words", "same words", "omega"], 2, "ok"),
    "newest": (["alpha", "beta", "omega"], 2, "ok"),
    "first": (["alpha", "beta", "omega"], 0, "ok"),
    "multi": (["alpha", MULTI, "omega"], 1, "ok"),
    "long": (["alpha", LONG, TALL, "omega"], 1, "ok"),
    "tall": (["alpha", LONG, TALL, "omega"], 2, "ok"),
    "far": ([f"prompt number {n}" for n in range(1, 17)], 2, "ok"),
    "slash": (["alpha", "/status", "beta", "!echo hi", "/compact", "omega"], 2, "ok"),
    "file": (["alpha", "beta", WRITES, "omega"], 1, "ok"),
    "resume": (["alpha", "beta", "gamma", "omega"], 2, "ok"),
    "missing": (["alpha", "beta", "omega"], 1, "not_found"),
    "steer": (["alpha", SLEEPS, "+steered", "omega"], 2, "not_found"),
    "legacy": (["alpha", "beta", "omega"], 1, "not_offered"),
    "busy": (["alpha", SLEEPS], 0, "busy"),
    "draft": (["alpha", "beta"], 0, "busy"),
    "inline": (["alpha", "beta", "omega"], 1, "not_offered"),
}


def is_prompt(text):
    return not text.startswith(("/", "!"))


def rollouts(home):
    return sorted(glob.glob(os.path.join(home.codex, "sessions", "**", "*.jsonl"), recursive=True))


def thread(home):
    """The records of the newest rollout, on what it keeps of those before it."""
    def read(path, end=None):
        with open(path, "rb") as f:
            lines = [json.loads(line) for line in f.read(end).splitlines()]
        base = lines[0]["payload"].get("history_base")
        if not base:
            return lines
        before = next(p for p in rollouts(home) if p.endswith(f"{base['thread_id']}.jsonl"))
        return read(before, base["end_byte_offset"]) + lines
    return read(rollouts(home)[-1])


def prompts(home):
    out = []
    for rec in thread(home):
        p = rec["payload"]
        if p.get("type") == "message" and p.get("role") == "user":
            text = "".join(c.get("text", "") for c in p["content"])
            if not text.startswith("<"):
                out.append(text)
    return out


def make_legacy(home):
    """The rollout as older releases wrote it: no history mode or ordinals,
    messages as `user_message`/`agent_message` events."""
    path = rollouts(home)[0]
    out = []
    for rec in map(json.loads, open(path)):
        rec.pop("ordinal", None)
        p = rec["payload"]
        if rec["type"] == "session_meta":
            p.pop("history_mode", None)
        if p.get("type") == "item_completed":
            item = p["item"]
            if item["type"] == "UserMessage":
                rec["payload"] = {"type": "user_message", "message": item["content"][0]["text"],
                                  "images": [], "local_images": [], "text_elements": []}
            elif item["type"] == "AgentMessage":
                rec["payload"] = {"type": "agent_message", "message": item["content"][0]["text"], "phase": None}
            else:
                continue
        out.append(json.dumps(rec))
    with open(path, "w") as f:
        f.write("\n".join(out) + "\n")
    for db in glob.glob(os.path.join(home.codex, "state_*")):
        os.remove(db)


class Session:
    def __init__(self, base, binp, port, size, case):
        self.base, self.binp, self.size, self.case = base, binp, size, case
        self.log = os.path.join(base, "stub.jsonl")
        self.home = Home(base, port)
        self.home.write(os.path.join(base, "dump"), EVENTS, EVENTS)
        self.start([])

    def start(self, args):
        argv = [self.binp, "--no-daemon", "--yolo", *args]
        if self.case == "inline":
            argv.append("--no-alt-screen")
        self.t = common.Tui(self.base, argv, self.home.work, self.home.env(), size=self.size)
        settle(self.t)
        t0 = time.time()
        while "session…" in self.t.plain() and time.time() - t0 < 20:
            time.sleep(0.3)
        time.sleep(1)

    def stop(self):
        self.t.keys("C-c", "C-c", pause=0.6)
        time.sleep(1)
        self.t.close()

    def answered(self):
        return sum(line.count('"task_complete"') for p in rollouts(self.home) for line in open(p))

    def send(self, text, wait=True):
        before = self.answered()
        for i, line in enumerate(text.split("\n")):
            if i:
                self.t.keys("C-j", pause=0.05)
            if line:
                subprocess.run(self.t.T + ["send-keys", "-t", "p", "-l", line])
        time.sleep(0.8)
        self.t.keys("Enter", pause=0.5)
        if text == "/status":
            self.t.keys("Escape", pause=0.8)
            return
        t0 = time.time()
        while wait and self.answered() == before and time.time() - t0 < 30:
            time.sleep(0.2)
        time.sleep(0.6)

    def walk(self, text, later, name):
        log = os.path.join(self.base, f"{name}.jsonl")
        if os.path.exists(log):
            os.remove(log)
        target = json.dumps({"text": text, "later": later})
        walk = os.path.join(os.path.dirname(os.path.abspath(__file__)), "rewind_walk.mjs")
        r = subprocess.run(["node", walk, self.t.sock, target, log], capture_output=True, text=True, timeout=180)
        self.t.cap(name)
        return json.loads(r.stdout) if r.stdout.strip() else {"ok": False, "reason": r.stderr[-300:]}


def run(case, base, binp, port, cols):
    said, at, expected = CASES[case]
    s = Session(base, binp, port, (cols, 30 if cols < 60 else 40), case)
    wrong = []
    try:
        for i, text in enumerate(said):
            if text.startswith("+"):
                s.send(text[1:])
            else:
                s.send(text, wait=not (case == "busy" and i == 1 or said[i + 1:i + 2] == ["+steered"]))
        said = [text.lstrip("+") for text in said]
        ids = {os.path.basename(p)[28:64] for p in rollouts(s.home)}
        if case in ("resume", "legacy"):
            s.stop()
            if case == "legacy":
                make_legacy(s.home)
            s.start(["resume", ids.copy().pop()])
        if case == "draft":
            s.t.type("half a thought")
        kept = [text for text in said if is_prompt(text)]
        at = kept.index(said[at]) if said.count(said[at]) == 1 else at
        name = f"{case}-{cols}"
        got = s.walk("words nobody sent" if case == "missing" else kept[at], kept[at + 1:], name)
        answer = "ok" if got["ok"] else got["reason"]
        if answer != expected:
            wrong.append(f"answered {answer}, not {expected}")
        if case == "resume" and got["ok"]:
            s.send("edited once")
            again = s.walk("beta", ["edited once"], name + "-again")
            if not again["ok"]:
                wrong.append(f"second walk: {again['reason']}")
            at = 1
        if case not in ("busy", "draft"):
            s.send("edited")
            want = (kept[:at] if got["ok"] else kept) + ["edited"]
            if prompts(s.home) != want:
                wrong.append(f"thread holds {prompts(s.home)}")
        if {os.path.basename(p)[28:64] for p in rollouts(s.home)} != ids:
            wrong.append("another thread id")
        if case == "file" and open(os.path.join(s.home.work, "kept.txt")).read() != "made\n":
            wrong.append("the file changed")
        shown = [text[:24] for text in prompts(s.home)]
        print(f"{'BAD' if wrong else 'ok '} {case:8} {cols:3} {answer:11} {got.get('ms', 0):5} ms  {shown} {'; '.join(wrong)}", flush=True)
    finally:
        s.t.close()
    return not wrong


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    rest = sys.argv[4:]
    cols = int(rest.pop(0)) if rest and rest[0].isdigit() else 120
    base = common.out_dir("codex", label, f"rewind-{cols}")
    stub = common.start_stub("stub_openai.py", port, os.path.join(base, "stub.jsonl"))
    try:
        good = [run(case, base, binp, port, cols) for case in rest or CASES]
    finally:
        stub.terminate()
    sys.exit(0 if all(good) else 1)


if __name__ == "__main__":
    main()
