"""Cursor's turn-dependent screens, hooks and resume, without a login.

    python3 scripts/verify-cli/cursor/stub_round.py <label> <bin> [--only CASE ...]

`<bin>` is a build's `cursor-agent-sea` (Windows: its `cursor-agent.cmd`). The backend is `rewind.py`'s loopback
stub with a made-up token in a scratch HOME, so nothing is billed and Cursor's
servers are not reached. A prompt holding `SHELL` also asks the CLI to run
`sleep 25; echo hi` (without `--force` it shows the approval first), `WRITE
<name>` to write that file (`../` leaves the workspace and asks).
`CURSOR_STUB_PORT=<base>` keeps the stub in a port range.

Cases: `screens` (trust page, idle box, drafts, `/` menu, Shift+Tab modes,
`/model`, footers under `--force`, `--auto-review`, `--plan`), `turns` (shell
and write approvals at three widths, busy row, follow-ups box, Ctrl+C, the
tell-instead field, the Chat's two-line send) and `resume` (every hook event
of `hooks.json`, `--resume <id>`, an unknown id, `--continue`, `/clear`, the
resume list, a second process's read of the store while the CLI holds it) and
`record` (the app's own `beforeSubmitPrompt` script, written by the ignored test
`writes_the_cursor_hook_for_a_probe` through cargo, records two tabs' chats).

Frames land in tmp/verify-cli/cursor/<label>/stub-<case>/ for
parsers/frames.probe.ts; `resume` prints the hook payloads' keys and PASS/FAIL.
On Windows no hook is registered: there Cursor 2026.12.23 and 2026.12.29 ran no
`beforeSubmitPrompt` command at all and dropped the prompt while one was in
`hooks.json` (the app registers none on Windows). `resume` reads its chat ids
from the store instead and skips the hook checks; `record` is Linux only.
The stub writes the store's messages itself, so the message shapes Cursor's
server writes (tool results, diffs) are not proven here.
"""
import argparse
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import rewind  # noqa: E402
from rewind import check, field, pb  # noqa: E402

common = rewind.common
EVENTS = ("sessionStart", "beforeSubmitPrompt", "preToolUse", "postToolUse", "beforeShellExecution",
          "afterShellExecution", "afterAgentResponse", "afterAgentThought", "stop", "sessionEnd")
READY = "→ Plan, search"
HOOKS = os.name != "nt"  # see the module's note
TWO_LINES = "Reply with exactly the word ok.\nThis second line belongs to the same message, ignore it."


class Handler(rewind.Handler):
    def envelope(self, flag, data):
        # The shell request goes out just before the turn's first answer text.
        if self.pending_shell and flag == 0 and field(data, 1, 1, 1):
            self.pending_shell = False
            args = pb((1, "sleep 25; echo hi"), (2, self.server.cwd), (4, "call-901"))
            super().envelope(0, pb((2, pb((1, 901), (15, "exec-901"), (14, args)))))
            # ShellStream: exit 3, rejected 5, permission denied 6.
            got = self.run.wait(lambda m: next((n for n in (3, 5, 6) if field(m, 2, 14, n) is not None), None), 90)
            self.server.shells.append(got)
        super().envelope(flag, data)

    def answer(self, run):
        request = run.wait(lambda m: field(m, 1))
        words = field(request, 2, 1, 1, 1) if request is not None else None
        self.run, self.pending_shell = run, bool(words) and b"SHELL" in words
        super().answer(run)


rewind.Handler = Handler


class Session(rewind.Session):
    def __init__(self, label, binary, name):
        # Its own scratch home: `h-rewind-<name>` is rewind.py's.
        super().__init__(label, binary, f"stub-{name}")
        self.out = common.out_dir("cursor", label, f"stub-{name}")
        self.server.shells = []
        self.log = os.path.join(self.home, "hooks.jsonl")
        dump = os.path.join(os.path.dirname(HERE), "hookdump.py")
        common.write_json(os.path.join(self.config, "hooks.json"), {"version": 1, "hooks": {
            e: [{"command": f"python3 -I {dump} {self.log} {e}"}] for e in (EVENTS if HOOKS else ())}})
        self.tab_env = {}

    def start(self, *args, trust=True, ready=READY):
        """As the app starts it (no `--force`, unlike `rewind.Session.launch`)."""
        if self.tui:
            self.tui.close()
        env = common.scratch_env(self.home, {
            "CURSOR_CONFIG_DIR": self.config, "CURSOR_AUTH_TOKEN": rewind.token(), "NO_OPEN_BROWSER": "1",
            "HTTP_PROXY": "", "HTTPS_PROXY": "", "http_proxy": "", "https_proxy": "", "NO_PROXY": "*", **self.tab_env})
        argv = [self.binary, rewind.tui_screens.AUTO_UPDATE_OFF, "--endpoint", f"http://127.0.0.1:{self.server.server_port}",
                *(["--trust"] if trust else []), *args]
        self.tui = common.Tui(self.out, argv, self.cwd, env, size=(120, 40))
        if ready:
            found = self.tui.wait(ready, 60)
            check(f"screen has {ready!r} ({' '.join(args) or 'fresh'})", found, "" if found else self.tui.plain()[-600:])
        time.sleep(1.5)

    def say(self, name):
        self.tui.cap(name)

    def sizes(self, name):
        for cols, rows in ((120, 40), (60, 30), (42, 24)):
            self.tui.size(cols, rows)
            self.tui.cap(name)
        self.tui.size(120, 40)

    def send(self, text, wait=None, secs=30):
        self.paste(text)
        time.sleep(0.4)
        self.tui.keys("Enter")
        if wait:
            found = self.tui.wait(wait, secs)
            check(f"screen has {wait!r}", found, "" if found else self.tui.plain()[-600:])
        time.sleep(1)

    def hooks(self):
        try:
            return [json.loads(line) for line in open(self.log)]
        except OSError:
            return []

    def chat_of(self, prompt):
        """The conversation the last `prompt` went into."""
        if HOOKS:
            return [h["input"] for h in self.hooks() if h["event"] == "beforeSubmitPrompt"][-1]["conversation_id"]
        short = [c for c, turns in rewind.stored(self).items() if turns and prompt in turns[-1]]
        return next((c for c in self.chats() if c[:8] in short), None)

    def chats(self):
        root = os.path.join(self.config, "chats")
        return sorted(c for d in os.listdir(root) for c in os.listdir(os.path.join(root, d))) if os.path.isdir(root) else []


def screens(s):
    s.start(trust=False, ready="Do you trust")
    s.sizes("trust")
    s.tui.keys("Down")
    s.say("trust-down")
    s.tui.keys("Up")
    s.tui.keys("a")
    check("trust: `a` opens the box", s.tui.wait(READY, 30))
    time.sleep(1.5)
    s.sizes("idle")
    s.tui.type("hello")
    s.say("typed")
    s.tui.keys("C-u", "C-j")
    s.tui.type("one")
    s.tui.keys("C-j")
    s.tui.type("two")
    s.say("draft")
    s.tui.keys("C-u", "C-u")
    s.tui.keys("C-c")
    s.say("idle-ctrlc")
    # The Chat's line reset: Ctrl+A, Ctrl+K, a write each, then the paste.
    s.start()
    s.tui.type("old draft")
    s.tui.type("\x01")
    s.tui.type("\x0b")
    s.paste("new words")
    time.sleep(0.6)
    s.say("reset")
    check("the split reset clears the box", "→ new words" in s.tui.plain() and "old draft" not in s.tui.plain())
    s.start()
    s.paste("line 1\nline 2\nline 3")
    time.sleep(1)
    s.sizes("paste-ml")
    s.start()
    s.tui.type("/")
    time.sleep(1)
    s.say("slash")
    s.tui.type("mod")
    time.sleep(1)
    s.say("slash-mod")
    s.tui.keys("C-u")
    for n in range(1, 5):
        s.tui.keys("BTab")
        time.sleep(1)
        s.say(f"mode{n}")
    s.tui.type("/model")
    time.sleep(0.6)
    s.tui.keys("Enter")
    check("/model opens", s.tui.wait("Available models", 15))
    time.sleep(1)
    s.sizes("model")
    s.tui.keys("Escape")
    time.sleep(1)
    s.say("model-esc")
    for flag in ("--force", "--auto-review", "--plan"):
        s.start(flag)
        s.say(flag.strip("-"))


def turns(s):
    s.start()
    s.send("please SHELL now", wait="Run this command?")
    s.sizes("dialog")
    s.tui.keys("Down", "Down")
    s.say("dialog-down2")
    s.tui.keys("Up", "Up", "y")
    time.sleep(4)
    s.sizes("busy")
    s.tui.type("and also say banana")
    s.say("busy-typed")
    s.tui.keys("Enter")
    time.sleep(2)
    s.say("busy-sent")
    s.tui.keys("C-c")
    time.sleep(2)
    s.say("ctrlc")
    s.tui.keys("C-c")
    time.sleep(1.5)
    s.say("ctrlc-idle")
    s.start()
    s.send("WRITE ../outside-hello.txt", wait="Write to this file?")
    s.sizes("edit-dialog")
    s.tui.keys("y")
    time.sleep(6)
    s.say("edit-after")
    check("write outside the workspace landed after `y`", os.path.exists(os.path.join(s.home, "outside-hello.txt")))
    s.start()
    s.send("WRITE inside.txt", wait="ANSWER")
    s.say("inside-after")
    check("write inside the workspace asked nothing", os.path.exists(os.path.join(s.cwd, "inside.txt")))
    s.start()
    s.send("please SHELL now", wait="Run this command?")
    s.tui.keys("Escape")
    time.sleep(1.5)
    s.say("tell-field")
    s.tui.keys("C-c")
    time.sleep(2)
    s.say("tell-ctrlc")
    s.start()
    s.tui.type("\x01")
    s.tui.type("\x0b")
    s.paste(TWO_LINES)
    time.sleep(0.4)
    s.say("sent-pre")
    count = len(s.server.prompts)
    s.tui.keys("Enter")
    check("two-line send", s.tui.wait("Add a follow-up", 30) and s.tui.wait("ANSWER", 30))
    time.sleep(2)
    s.sizes("sent-done")
    sent = s.server.prompts[count:]
    check("two lines arrived whole", [t for t, _ in sent] == [TWO_LINES], str(sent))


def resume(s):
    s.start("--continue", ready=None)
    found = s.tui.wait("No previous chats found.", 30)
    check("--continue with no chat says so", found, s.tui.plain()[-300:])
    check("... and exits 1", s.tui.wait("EXITED 1", 10))
    s.start()
    time.sleep(6)
    starts = [h for h in s.hooks() if h["event"] == "sessionStart"]
    if HOOKS:
        check("fresh launch fires sessionStart once", len(starts) == 1, str(len(starts)))
    s.send("first PELICAN WRITE p.txt", wait="ANSWER 1 to")
    time.sleep(3)
    try:
        read = rewind.stored(s)
        check("store readable while the CLI holds it", any("PELICAN" in p for v in read.values() for p in v), str(read))
    except Exception as e:  # noqa: BLE001
        check("store readable while the CLI holds it", False, f"{type(e).__name__}: {e}")
    s.send("then SHELL", wait="Run this command?")
    s.tui.keys("y")
    # Not by number: a request the CLI sent again counts too (Windows, both builds).
    check("second answer", s.tui.wait("to: then SHELL", 45))
    time.sleep(3)
    if HOOKS:
        prompts = [h["input"] for h in s.hooks() if h["event"] == "beforeSubmitPrompt"]
        check("beforeSubmitPrompt at each prompt", len(prompts) == 2, str(len(prompts)))
        cid = prompts[0]["conversation_id"] if prompts else "none"
        check("conversation_id is the chat folder's name, and the first key", cid in s.chats() and next(iter(prompts[0])) == "conversation_id", cid)
    else:
        cid = s.chat_of("then SHELL")
        check("both prompts are in one chat folder", cid is not None and len(s.chats()) == 1, str(s.chats()))
    seen = {}
    for h in s.hooks():
        seen.setdefault(h["event"], sorted(h["input"] or {}))
    for event, keys in seen.items():
        print(f"hook {event}: {keys}")
    env = [h for h in s.hooks() if h["event"] == "beforeSubmitPrompt"]
    if HOOKS:
        check("the CLI's own hook env has no CURSOR_CONVERSATION_ID", bool(env) and "CURSOR_CONVERSATION_ID" not in env[0]["env_names"])

    def again(name, args, want_chat, ready="→ Add a follow-up", shows=None):
        before, chats = len([h for h in s.hooks() if h["event"] == "sessionStart"]), s.chats()
        s.start(*args, ready=ready)
        time.sleep(5)
        s.say(name)
        if shows:
            check(f"{name}: history drawn", shows in s.tui.plain())
        after = len([h for h in s.hooks() if h["event"] == "sessionStart"])
        print(f"{name}: sessionStart {before} -> {after}, new chat folders {sorted(set(s.chats()) - set(chats))}")
        n = len(s.server.prompts)
        s.send(f"{name} prompt", wait=f"ANSWER {n + 1} to")
        time.sleep(0 if HOOKS else 3)
        got = s.chat_of(f"{name} prompt")
        check(f"{name}: prompt goes into {want_chat}", got == want_chat, got)
        return before, after

    a = again("resume-id", ["--resume", cid], cid, shows="PELICAN")
    check("--resume fires no sessionStart", a[0] == a[1])
    b = again("continue", ["--continue"], cid, shows="resume-id prompt")
    check("--continue fires no sessionStart", b[0] == b[1])
    unknown = "0f0f0f0f-0000-4000-8000-0f0f0f0f0f0f"
    again("resume-unknown", ["--resume", unknown], unknown, ready=READY)
    s.tui.type("/clear")
    time.sleep(0.6)
    s.tui.keys("Enter")
    time.sleep(3)
    s.say("cleared")
    n = len(s.server.prompts)
    s.send("after clear", wait=f"ANSWER {n + 1} to")
    time.sleep(0 if HOOKS else 3)
    got = s.chat_of("after clear")
    check("/clear starts another chat", got not in (cid, unknown) and got in s.chats(), got)
    s.start("--resume", ready=None)
    time.sleep(7)
    s.sizes("resume-list")
    s.tui.keys("Down")
    s.say("resume-down")
    s.tui.keys("Escape")
    time.sleep(1)
    s.say("resume-esc")
    print("work dir:", s.cwd, "\nhome:", s.home)


def record(s):
    script = os.path.join(s.home, "hooks dir", f"{common.SLUG}_cursor_session.sh")
    live = os.path.join(s.home, "live")
    os.makedirs(os.path.dirname(script))
    os.makedirs(live)
    r = subprocess.run(
        ["cargo", "test", "-q", "-p", common.SLUG, "--lib", "writes_the_cursor_hook_for_a_probe", "--", "--ignored"],
        cwd=common.ROOT, capture_output=True, text=True,
        env=common.clean_environ({"CURSOR_PROBE_SCRIPT": script, "CURSOR_PROBE_LIVE": live, "CURSOR_PROBE_HOME": s.home}))
    check("the app wrote and registered its hook", r.returncode == 0 and os.path.exists(script), r.stderr[-800:])
    uid_var, agent_var = common.ENV_PREFIX + "TAB_UID", common.ENV_PREFIX + "TAB_AGENT"
    tabs = {"A": "a0000000-0000-4000-8000-00000000000a", "B": "b0000000-0000-4000-8000-00000000000b"}

    def recorded(tab):
        try:
            return open(os.path.join(live, tabs[tab])).read().strip()
        except OSError:
            return None

    ids = {}
    for tab in "AB":
        s.tab_env = {uid_var: tabs[tab], agent_var: "cursor-agent"}
        s.start()
        time.sleep(3)
        if tab == "A":
            check("a launch with no prompt records nothing", recorded("A") is None)
        n = len(s.server.prompts)
        s.send(f"prompt of tab {tab}", wait=f"ANSWER {n + 1} to")
        time.sleep(3)
        ids[tab] = [h["input"] for h in s.hooks() if h["event"] == "beforeSubmitPrompt"][-1]["conversation_id"]
        check(f"tab {tab} recorded the chat of its own prompt", recorded(tab) == ids[tab], f"{recorded(tab)} {ids[tab]}")
    check("the two tabs record different chats", recorded("A") != recorded("B"))
    check("the hook left its proof", os.path.exists(os.path.join(live, "cursor.hook")))


CASES = {"screens": screens, "turns": turns, "resume": resume, "record": record}


def main():
    ap = argparse.ArgumentParser(usage=__doc__)
    ap.add_argument("label")
    ap.add_argument("binary")
    ap.add_argument("--only", nargs="*", default=list(CASES))
    a = ap.parse_args()
    for name in a.only:
        print(f"== {name}", flush=True)
        s = Session(a.label, a.binary, name)
        try:
            CASES[name](s)
        finally:
            s.close()
    sys.exit(f"{len(rewind.FAILED)} failed: {rewind.FAILED}" if rewind.FAILED else 0)


if __name__ == "__main__":
    main()
