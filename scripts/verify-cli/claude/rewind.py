"""Claude's `/rewind`, driven by the app's own walk, offline against a stub.

    python3 scripts/verify-cli/claude/rewind.py <label> <claude-bin> <port> [case ...]
    → tmp/verify-cli/claude/<label>/rewind/<case>/*.esc, walk.jsonl, records.txt

No login, no paid turn (`stub_anthropic.py` on `<port>`, a scratch HOME). Each
case holds a chat, runs `mobile-web/src/terminal/rewind/claude.ts` on the pane
(`rewind_walk.mjs`), sends an edited prompt and checks: the walk's answer, the
box left empty, the file the agent wrote unchanged and one session file, whose
records and parents `records.txt` lists. Cases (default: all; the renderer and
size are part of the name):

  inline120 inline60 inline42 full120 full60 full42 inline_low (80x14)
            a file written after the target, two prompts of the same words, a
            multi-line and a 3,000-character one, a local command and `!` line
            in between; one walk to each, the newest first, the first last
  full_low  fullscreen at 80x14 cuts "Restore conversation" off when a file
            changed: refused, nothing dropped; without a change it works
  far       25 prompts in a short pane: back to the second
  resumed   after `/exit` and `--resume`; then resumed again: which branch shows
  hooks     SessionStart/UserPromptSubmit hooks: the first prompt has a parent
  nockpt    `CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING=1`: the picker restores at once
  absorbed  a prompt queued mid-turn and taken in by the running turn
  command   the edited prompt is a slash command
  refused   a draft in the box, a running turn, a prompt from before `/compact`
            and unknown words: nothing dropped, the box as it was
"""
import glob
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common  # noqa: E402
import resume_open  # noqa: E402
from send_now import records  # noqa: E402

SIZES = {"inline120": ("default", 120, 40), "inline60": ("default", 60, 30), "inline42": ("default", 42, 24),
         "full120": ("fullscreen", 120, 40), "full60": ("fullscreen", 60, 30), "full42": ("fullscreen", 42, 24),
         "inline_low": ("default", 80, 14)}
CASES = [*SIZES, "full_low", "far", "resumed", "hooks", "nockpt", "absorbed", "command", "refused"]
HOOK = "echo '{\"hookSpecificOutput\":{\"hookEventName\":\"%s\",\"additionalContext\":\"probe\"}}'"


class Chat:
    def __init__(self, case, label, binp, port, tui="default", size=(120, 40), env=None, hooks=None):
        self.out = common.out_dir("claude", label, "rewind", case)
        subprocess.run(["rm", "-rf", os.path.join(self.out, "home"), os.path.join(self.out, "work")], check=True)
        self.home, self.work, self.env = resume_open.setup(self.out, port)
        self.env.update(env or {})
        # Its own repository, or Claude asks to trust the one around it.
        subprocess.run(["git", "init", "-q", self.work], check=True)
        config = os.path.join(self.home, ".claude.json")
        with open(config) as f:
            state = json.load(f)
        state["projects"][self.work].update(hasClaudeMdExternalIncludesApproved=False,
                                            hasClaudeMdExternalIncludesWarningShown=True)
        common.write_json(config, state)
        common.write_json(os.path.join(self.home, ".claude", "settings.json"),
                          {"apiKeyHelper": "echo sk-ant-stub-key", "tui": tui, "hooks": hooks or {}})
        self.binp, self.size, self.log = binp, size, os.path.join(self.out, "walk.jsonl")
        self.stub_log = os.path.join(os.path.dirname(self.out), "stub.jsonl")
        open(self.log, "w").close()
        self.t, self.fails = None, []
        self.start()

    def start(self, *argv):
        if self.t:
            self.t.close()
        self.t = common.Tui(self.out, [self.binp, "--model", "claude-stub", *argv], self.work, self.env, size=self.size)
        self.t.wait("auto mode on", 20)
        time.sleep(3)

    def box(self):
        lines = self.t.plain().splitlines()
        rules = [i for i, line in enumerate(lines) if line.startswith("───")]
        return "\n".join(lines[rules[-2] + 1:rules[-1]]).replace("\u00a0", " ").strip() if len(rules) > 1 else None

    def idle(self, secs=30):
        until = time.time() + secs
        while time.time() < until:
            if self.box() == "❯" and "to interrupt" not in self.t.plain():
                return
            time.sleep(0.3)
        self.fails.append("never idle")

    def send(self, text, wait=True):
        """As the app types it: 256 characters a write, Ctrl+J for a line break."""
        for at, line in enumerate(text.split("\n")):
            if at:
                self.t.keys("C-j", pause=0.1)
            for start in range(0, len(line), 256):
                self.t.type(line[start:start + 256])
        self.t.keys("Enter")
        time.sleep(1.5)
        if wait:
            self.idle()

    def write(self, name, text="made by the agent"):
        self.send(f'STUB:CALL Write {json.dumps({"file_path": os.path.join(self.work, name), "content": text})}')

    def walk(self, text, later):
        r = subprocess.run(["node", os.path.join(common.HERE, "claude", "rewind_walk.mjs"), self.t.sock,
                            json.dumps({"text": text, "later": later}), self.log],
                           capture_output=True, text=True, cwd=common.ROOT)
        if r.returncode:
            raise RuntimeError(r.stderr)
        return json.loads(r.stdout)

    def check(self, name, ok):
        if not ok:
            self.fails.append(name)

    def edit(self, sent, at, new):
        """Walks back to `sent[at]`, sends `new`; the prompts now in the chat."""
        got = self.walk(sent[at], sent[at + 1:])
        self.t.cap(f"walked-{sent[at][:12].strip()}")
        print("   ", repr(sent[at][:40]), "->", got)
        self.check(f"walk to {sent[at][:30]!r}: {got}", got.get("ok"))
        self.check(f"box not empty: {self.box()!r}", self.box() == "❯")
        self.send(new)
        return [*sent[:at], new]

    def transcripts(self):
        return glob.glob(os.path.join(self.home, ".claude", "projects", "*", "*.jsonl"))

    def finish(self):
        files = self.transcripts()
        self.check(f"{len(files)} session files", len(files) == 1)
        with open(os.path.join(self.out, "records.txt"), "w") as f:
            f.write("\n".join(records(files[0])) + "\n")


def sizes(c):
    long = " ".join(f"word{i}" for i in range(400)) + " end"
    write = f'STUB:CALL Write {json.dumps({"file_path": os.path.join(c.work, "made.txt"), "content": "made by the agent"})}'
    sent = ["first prompt", "same words", "line one\nline two\n\nline four", write, long, "/context", "! echo hello",
            "same words", "newest prompt"]
    for text in sent:
        c.send(text)
    path = os.path.join(c.work, "made.txt")
    # The user's own change since: "Restore code" would lose it.
    with open(path, "a") as f:
        f.write("\nand by the user")
    for at, new in ((8, "edited newest"), (7, "edited twin"), (4, "edited long"), (3, "edited write"),
                    (2, "edited lines"), (1, "edited same"), (0, "edited first")):
        sent = c.edit(sent, at, new)
    with open(path) as f:
        c.check("the file changed", f.read() == "made by the agent\nand by the user")
    c.t.cap("end")
    screen = c.t.plain()
    c.check("the chat still shows a dropped prompt", "edited first" in screen and "same words" not in screen)


def run_case(case, label, binp, port):
    print(case)
    if case in SIZES:
        tui, cols, rows = SIZES[case]
        c = Chat(case, label, binp, port, tui, (cols, rows))
    elif case == "full_low":
        c = Chat(case, label, binp, port, "fullscreen", (80, 14))
    elif case == "hooks":
        c = Chat(case, label, binp, port, hooks={
            event: [{"hooks": [{"type": "command", "command": HOOK % event}]}] for event in ("SessionStart", "UserPromptSubmit")})
    elif case == "nockpt":
        c = Chat(case, label, binp, port, env={"CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING": "1"})
    else:
        c = Chat(case, label, binp, port, size=(60, 24) if case == "far" else (120, 40))
    try:
        if case in SIZES:
            sizes(c)
        elif case == "full_low":
            c.send("alpha")
            c.write("made.txt")
            c.send("beta")
            write = "STUB:CALL Write " + json.dumps({"file_path": os.path.join(c.work, "made.txt"), "content": "made by the agent"})
            got = c.walk("alpha", [write, "beta"])
            c.check(f"cut page: {got}", got.get("reason") == "not_offered")
            c.check(f"box not empty: {c.box()!r}", c.box() == "❯")
            c.check("the file went", os.path.exists(os.path.join(c.work, "made.txt")))
            c.edit(["alpha", write, "beta"], 2, "edited beta")
        elif case == "far":
            sent = [f"prompt number {i}" for i in range(25)]
            for text in sent:
                c.send(text)
            c.edit(sent, 1, "edited second")
        elif case == "resumed":
            sent = ["alpha", "beta", "gamma"]
            for text in sent:
                c.send(text)
            session = os.path.basename(c.transcripts()[0])[:-6]
            for turn in range(2):
                c.t.type("/exit")
                time.sleep(1)
                c.t.keys("Enter")
                c.t.wait("EXITED", 15)
                c.start("--resume", session)
                c.t.cap(f"resumed-{turn}")
                if turn == 0:
                    c.edit(sent, 1, "edited beta")
            screen = c.t.plain()
            c.check("resume shows a dropped prompt", "edited beta" in screen and "gamma" not in screen)
        elif case in ("hooks", "nockpt"):
            sent = ["alpha", "beta"]
            for text in sent:
                c.send(text)
            c.write("made.txt")
            sent.append("STUB:CALL Write " + json.dumps({"file_path": os.path.join(c.work, "made.txt"), "content": "made by the agent"}))
            sent = c.edit(sent, 2, "edited write")
            c.check("the file went", os.path.exists(os.path.join(c.work, "made.txt")))
            c.edit(sent, 0, "edited alpha")
        elif case == "absorbed":
            slow = 'STUB:CALL Bash {"command":"sleep 6"}'
            c.send("alpha")
            c.send(slow, wait=False)
            c.send("taken in mid-turn")
            c.send("beta")
            c.edit(["alpha", slow, "taken in mid-turn", "beta"], 2, "edited mid-turn")
        elif case == "command":
            c.send("alpha")
            c.send("beta")
            c.send("gamma")
            sent = c.edit(["alpha", "beta", "gamma"], 1, "/context")
            c.send("after the command")
            c.edit([*sent, "after the command"], 2, "/nosuchcommand now")
            c.send("the end")
        elif case == "refused":
            c.send("alpha")
            c.send("beta")
            c.check("unknown words", c.walk("never said", ["beta"]).get("reason") == "not_found")
            c.check("wrong place", c.walk("alpha", []).get("reason") == "not_found")
            c.t.type("my draft")
            got = c.walk("alpha", ["beta"])
            c.check(f"draft: {got}", got.get("reason") == "busy")
            c.check(f"draft lost: {c.box()!r}", c.box() == "❯ my draft")
            c.t.keys("C-u")
            c.send('STUB:CALL Bash {"command":"sleep 5"}', wait=False)
            got = c.walk("alpha", ["beta", 'STUB:CALL Bash {"command":"sleep 5"}'])
            c.check(f"running turn: {got}", got.get("reason") == "busy")
            c.idle()
            c.send("/compact")
            time.sleep(3)
            c.send("gamma")
            got = c.walk("beta", ['STUB:CALL Bash {"command":"sleep 5"}', "/compact", "gamma"])
            c.check(f"before the compact: {got}", got.get("reason") == "not_found")
            c.check(f"box not empty: {c.box()!r}", c.box() == "❯")
        c.finish()
    finally:
        c.t.cap("last")
        c.t.close()
    print("   ", "OK" if not c.fails else "FAILED: " + "; ".join(c.fails))
    return not c.fails


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    stub = common.start_stub("stub_anthropic.py", port, os.path.join(common.out_dir("claude", label, "rewind"), "stub.jsonl"))
    try:
        results = [run_case(case, label, binp, port) for case in sys.argv[4:] or CASES]
    finally:
        stub.terminate()
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
