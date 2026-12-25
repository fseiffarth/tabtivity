"""Muse's `/rewind`, driven by the app's own walk, offline (`--provider echo`).

Usage: rewind.py <label> <bin> [case…]
    → tmp/verify-cli/muse/<label>/rewind/<case>/*.esc, walk.jsonl

Each case plays a session, runs `mobile-web/src/terminal/rewind/muse.ts` on the
real screen (`rewind_walk.mjs`), sends an edited prompt and checks: the walk's
answer, the empty input box, the kept and dropped prompts in the session log
the edit went into, and that a file written after the prompt stays. Cases:

  places   120, 60 and 42 columns: prompts with the same words, one of several
           lines, a long one, a paste shown as a chip, a slash command and a
           `!` line (which writes the file) between; one walk to each
  scroll   25 prompts on a 16-row pane, to the oldest, two of the same words
           next to each other where the list scrolls
  tall     a prompt taller than the pane
  resumed  the session resumed, and then the branch itself resumed
  queued   a prompt queued behind a turn, one handed back by Esc
  refused  a draft, a running turn, a new session, unknown words, wrong place

The echo provider calls no tools, so the file is written by a `!` line, not by
the agent. Prints PASS/FAIL per check.
"""
import json
import os
import shutil
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

if len(sys.argv) < 3:
    sys.exit(__doc__)
label, binp, only = sys.argv[1], common.binary(sys.argv[2]), sys.argv[3:]
WALK = os.path.join(common.HERE, "muse", "rewind_walk.mjs")
results = []


class Case:
    def __init__(self, name, size=(120, 40), delay=0):
        self.name, self.size, self.delay = name, size, delay
        self.out = common.out_dir("muse", label, "rewind", name)
        shutil.rmtree(self.out)
        self.home = common.out_dir("muse", label, "rewind", name, "home")
        self.work = os.path.join(self.home, "work")
        os.makedirs(self.work)
        # 1.5.5's first-run panel would take the first keys (welcome.py).
        os.makedirs(os.path.join(self.home, ".config", "muse"))
        common.write_json(os.path.join(self.home, ".config", "muse", "settings.json"),
                          {"schema_version": 1, "tui": {"welcome_shown": True}})
        self.t = None
        self.launch()

    def launch(self, *args):
        if self.t:
            self.t.close()
        self.t = common.Tui(self.out, [binp, "--provider", "echo", "--disable-sandbox", "--echo-delay-ms", str(self.delay), *args],
                            self.work, common.scratch_env(self.home, {"MUSE_NO_AUTO_UPDATE": "1"}), size=self.size, keep=5)
        time.sleep(6)
        self.t.keys("Enter")  # the trust question on a first launch
        time.sleep(3)

    def check(self, what, ok, detail=""):
        results.append(ok)
        print(f"{'PASS' if ok else 'FAIL'}  {self.name}: {what}" + (f"  ({detail})" if detail and not ok else ""), flush=True)

    def quiet(self):
        time.sleep(1)
        calm = 0
        for _ in range(240):
            calm = 0 if "esc to interrupt" in self.t.plain() else calm + 1
            if calm > 2:
                return
            time.sleep(0.4)

    def send(self, text, wait=True):
        if "\n" in text or len(text) > 200:
            subprocess.run(self.t.T + ["set-buffer", "-b", "x", text])
            subprocess.run(self.t.T + ["paste-buffer", "-p", "-b", "x", "-t", "p"])
            time.sleep(0.6)
        else:
            self.t.type(text)
        self.t.keys("Enter")
        if wait:
            self.quiet()

    def walk(self, text, later):
        r = subprocess.run(["node", WALK, self.t.sock, json.dumps({"text": text, "later": later}), os.path.join(self.out, "walk.jsonl")],
                           capture_output=True, text=True, cwd=common.ROOT)
        try:
            return json.loads(r.stdout)
        except ValueError:
            return {"error": r.stderr[-400:]}

    def box(self):
        """The input box's rows between its rules, or None."""
        rows = self.t.plain().rstrip().split("\n")
        rules = [i for i, row in enumerate(rows) if row.startswith("───")]
        return "\n".join(rows[rules[-2] + 1:rules[-1]]).strip() if len(rules) > 1 else None

    def logs(self):
        found = []
        for root, _, files in os.walk(os.path.join(self.home, ".local", "share", "muse", "sessions")):
            if "session.jsonl" in files and os.sep + "subagent" not in root:
                found.append(os.path.join(root, "session.jsonl"))
        return sorted(found)

    def prompts(self):
        """The newest session's prompts: those its branch kept, then its own."""
        kept = []
        for line in open(self.logs()[-1], errors="replace"):
            record = json.loads(line)
            payload = record.get("payload") or {}
            if record.get("payload_type") == "session.fork.turn":
                kept.append(payload["turn"].get("prompt"))
            elif payload.get("kind") == "run" and payload["event"].get("kind") == "started" and payload["event"].get("prompt"):
                kept.append(payload["event"]["prompt"])
        return kept

    def edit(self, sent, at, edited):
        """Walks to `sent[at]`, sends `edited` and returns the prompts now."""
        before = len(self.logs())
        got = self.walk(sent[at], sent[at + 1:])
        self.t.cap(f"walked-{at}")
        self.check(f"walk to #{at} {sent[at][:24]!r}: {got}", got.get("ok") is True)
        if not got.get("ok"):
            return sent
        self.check("  the box is empty", self.box() == "❯", self.box())
        self.send(edited)
        now = sent[:at] + [edited]
        self.check("  a session of its own", len(self.logs()) == before + 1)
        self.check("  its log keeps what came before, and the edit", self.prompts() == now, self.prompts())
        return now


def places():
    for size in ((120, 40), (60, 30), (42, 24)):
        c = Case(f"places-{size[0]}", size)
        paste = "\n".join(f"größe {i} of the pasted text" for i in range(50))
        sent = ["first of all", "same words", "one\ntwo lines\n\nfour", "same words", "long" + " words that go on" * 14, paste, "newest"]
        try:
            for i, text in enumerate(sent):
                c.send(text)
                if i == 1:
                    c.send("/recap")
                    c.t.keys("Escape")
                if i == 3:
                    c.send("!echo made > kept.txt")
            c.t.cap("played")
            for at in (6, 5, 4, 3, 2, 1, 0):
                sent = c.edit(sent, at, f"edited {at}")
            c.check("the file stays", open(os.path.join(c.work, "kept.txt")).read() == "made\n")
        finally:
            c.t.close()


def scroll():
    c = Case("scroll", (60, 16))
    sent = [f"prompt {i}" if i not in (9, 10, 11) else "the same" for i in range(25)]
    try:
        for text in sent:
            c.send(text)
        sent = c.edit(sent, 10, "edited ten")
        c.edit(sent, 0, "edited first")
    finally:
        c.t.close()


def tall():
    c = Case("tall", (80, 20))
    sent = ["before", "\n".join(f"line {i}" for i in range(60)), "after"]
    try:
        for text in sent:
            c.send(text)
        c.edit(sent, 1, "edited tall")
    finally:
        c.t.close()


def resumed():
    c = Case("resumed", (100, 30))
    sent = ["one", "two", "three"]
    try:
        for text in sent:
            c.send(text)
        c.launch("resume", "--last")
        sent = c.edit(sent, 1, "edited two")
        c.launch("resume", os.path.basename(os.path.dirname(c.logs()[-1])))
        c.t.cap("branch-resumed")
        c.send("four")
        sent = c.edit(sent + ["four"], 1, "edited again")
        # Muse blocks what follows a rewind in a resumed session, and only that.
        got = c.walk("edited again", [])
        c.check(f"a blocked prompt: {got}", got.get("reason") == "not_offered" and c.box() == "❯", c.box())
        c.edit(sent, 0, "edited one")
    finally:
        c.t.close()


def queued():
    c = Case("queued", (100, 30), delay=2500)
    try:
        c.send("one")
        c.send("two", wait=False)
        time.sleep(0.8)
        c.send("queued")
        time.sleep(4)
        c.quiet()
        c.send("handed back", wait=False)
        time.sleep(1)
        c.t.keys("Escape")
        time.sleep(1.5)
        c.t.keys("C-c")
        c.send("three")
        # The log names neither the queued prompt (a run with an empty prompt)
        # nor, once its run is marked retracted, the one handed back.
        got = c.walk("two", ["three"])
        c.check(f"walk past both: {got}", got.get("ok") is True)
        c.send("edited two")
        c.check("the log keeps the first", c.prompts() == ["one", "edited two"], c.prompts())
    finally:
        c.t.close()


def refused():
    c = Case("refused", (100, 30), delay=4000)
    try:
        got = c.walk("one", [])
        c.check(f"a new session: {got}", got.get("reason") == "not_found" and c.box() == "❯", c.box())
        c.send("one", wait=False)
        time.sleep(1.5)
        got = c.walk("one", [])
        c.check(f"a running turn: {got}", got.get("reason") == "busy")
        c.quiet()
        c.send("two")
        for what, text, later in (("unknown words", "never said", ["two"]), ("wrong place", "one", []), ("too far back", "one", ["zero", "two"])):
            got = c.walk(text, later)
            c.check(f"{what}: {got}", got.get("reason") == "not_found" and c.box() == "❯", c.box())
        c.t.type("a draft")
        got = c.walk("one", ["two"])
        c.check(f"a draft: {got}", got.get("reason") == "busy" and c.box() == "❯ a draft", c.box())
        c.check("nothing branched", len(c.logs()) == 1)
    finally:
        c.t.close()


CASES = {f.__name__: f for f in (places, scroll, tall, resumed, queued, refused)}
for name in only or CASES:
    CASES[name]()
print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
