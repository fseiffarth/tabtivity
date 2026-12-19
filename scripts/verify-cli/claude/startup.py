"""Claude's start-up dialogs and the `--remote-control` start, offline against a stub.

    python3 scripts/verify-cli/claude/startup.py <label> <claude-bin> <port> [case ...]
    → tmp/verify-cli/claude/<label>/startup/<case>/*.esc

No login, no paid turn: a scratch HOME with an `apiKeyHelper`, `stub_anthropic.py`
on `<port>`. Cases (default: all):

  trust      a folder Claude has not been told to trust: the "Accessing workspace"
             question (rows without numbers, `Enter to confirm · Esc to cancel`;
             2.1.341 draws its key hints in lower case, `enter to confirm`)
  imports    a trusted folder whose CLAUDE.md imports a file from outside it: the
             "Allow external CLAUDE.md file imports?" question (its footer too)
  tasks      a subagent run in the background, then `/tasks`: the dialog's footer
             (`subagentInput.ts` reads `Enter to view · Esc to close`; lower case since 2.1.341?);
             the task runs 30 s (`agent`, `tasks`, `detail`), then `done` is `/tasks` after it finished
  ask        an AskUserQuestion answered in the free-text row with `freeTextWrites`'
             walk (Down, Down, the words, Enter) as the phone and the Chat write it: one
             question (`ask`) and a multi-select one (`askmulti`; typing ticks the box,
             a second Enter unticks it)
  draft      2.1.339: "permission prompts wait while you have an unsent message". A Bash call
             that needs approval comes while text sits in the box; does the dialog draw?
             while an allowed `sleep` runs, and Ctrl+U clears it at the end
  draft_stash  the same, then Ctrl+S and Enter: does the stash free the dialog, and the draft come back?
  draft_answer  the same, then what the Chat and the phone send on 2.1.339+: Ctrl+S and the
             row's walk (Down x3, Enter = "No") in one write, no wait between
  draft_answer_<ms>  the same with Ctrl+S, <ms> of wait, then the keys a key at a time as the app paces them
  ask_draft  an AskUserQuestion (two questions) comes while text sits in the box: does the
             dialog draw, what does the footer say, does Down move it; then Ctrl+S and
             the walk to the second answer (Down, Enter) in one write, then the next question
  auto       `--permission-mode auto` against the stub, which is no server to check with: the "Auto
             mode can't check actions in this session" screen (`readClaudeAutoModePage`) at
             110, 60 and 42 columns, then Enter (stay): what comes next
  auto_esc   the same, answered with Esc
  remote     `--remote-control` as the app adds it, in a trusted folder: what the
             first screen says (2.1.339: "Remote Control asks in the terminal first")

Frames are 110x36 and 60x30; replay them with parsers/frames.probe.ts. The tab
variables are unset (common.Tui).
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

CASES = ["trust", "imports", "remote", "tasks", "ask", "askmulti", "draft", "draft_stash", "draft_answer", "ask_draft",
         "auto", "auto_esc"]


def skip_questions(t):
    """The start-up questions of a folder under the repo: trust it, keep imports off."""
    for _ in range(10):
        plain = t.plain()
        if "Yes, I trust this folder" in plain:
            t.keys("Down", "Enter") if "❯ No" in plain else t.keys("Enter")
        elif "Allow external CLAUDE.md" in plain:
            t.keys("Enter")
        time.sleep(1.5)


def run_case(case, label, binp, port):
    out = common.out_dir("claude", label, "startup", case)
    home = os.path.join(out, "home")
    work = os.path.join(out, "work")
    os.makedirs(os.path.join(home, ".claude"), exist_ok=True)
    os.makedirs(work, exist_ok=True)
    common.write_json(os.path.join(home, ".claude", "settings.json"), {"apiKeyHelper": "echo sk-ant-stub-key"})
    projects = {} if case == "trust" else {work: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}}
    common.write_json(os.path.join(home, ".claude.json"),
                      {"hasCompletedOnboarding": True, "theme": "dark", "numStartups": 5, "projects": projects})
    if case == "imports":
        with open(os.path.join(out, "outside.md"), "w") as f:
            f.write("outside note\n")
        with open(os.path.join(work, "CLAUDE.md"), "w") as f:
            f.write("@../outside.md\n")
    args = ["--remote-control", "--name", "probe"] if case == "remote" else []
    if case in ("tasks", "ask", "askmulti"):
        args = ["--model", "claude-stub", "--permission-mode", "default", "--allowedTools", "Bash,Agent"]
    stash = case == "draft_stash"
    if case in ("draft", "draft_stash", "ask_draft") or case.startswith("draft_answer"):
        args = ["--model", "claude-stub", "--permission-mode", "default", "--allowedTools", "Bash(sleep *)"]
    if case in ("auto", "auto_esc"):
        args = ["--model", "claude-stub", "--permission-mode", "auto"]
    env = common.clean_environ(common.scratch_env(home, {
        "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{port}",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        "DISABLE_AUTOUPDATER": "1",
        "CLAUDE_CODE_MAX_RETRIES": "0",
    }))
    for k in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE"):
        env.pop(k, None)
    t = common.Tui(out, [binp, *args], work, env, size=(110, 36))
    try:
        time.sleep(12)
        t.cap("first")
        t.size(60, 30)
        t.cap("first")
        if case == "remote":
            t.size(110, 36)
            skip_questions(t)
            time.sleep(5)
            t.cap("started")
        if case == "ask_draft":
            t.size(110, 36)
            skip_questions(t)
            wait = json.dumps({"command": "sleep 12", "description": "wait"})
            one = [{"label": "Alpha", "description": "first"}, {"label": "Beta", "description": "second"}]
            ask = {"questions": [{"header": "Pick", "question": "Which one should the probe take?", "multiSelect": False, "options": one},
                                 {"header": "Then", "question": "And which one after that?", "multiSelect": False, "options": one}]}
            t.type(f"STUB:SEQ Bash {wait} ;; AskUserQuestion {json.dumps(ask)}")
            t.keys("Enter")
            time.sleep(4)
            t.type("half a message")
            time.sleep(14)
            t.cap("held")
            t.keys("Down")
            t.cap("held_down")
            t.keys("C-s")
            time.sleep(2)
            t.cap("stashed")
            t.send_keys("Down", "Enter")
            time.sleep(3)
            t.cap("second")
            t.send_keys("Enter")
            time.sleep(3)
            t.cap("review")
            t.keys("Enter")
            time.sleep(4)
            t.cap("answered")
        if case in ("draft", "draft_stash") or case.startswith("draft_answer"):
            t.size(110, 36)
            skip_questions(t)
            wait = json.dumps({"command": "sleep 12", "description": "wait"})
            need = json.dumps({"command": "touch draft.txt", "description": "needs approval"})
            t.type(f"STUB:SEQ Bash {wait} ;; Bash {need}")
            t.keys("Enter")
            time.sleep(4)
            t.type("half a message")
            t.cap("typed")
            time.sleep(14)
            t.cap("after_sleep")
            time.sleep(8)
            t.cap("later")
            if case.startswith("draft_answer"):
                # `draft_answer`: all in one write. `draft_answer_<ms>`: Ctrl+S, <ms>, then the walk a key at
                # a time 80 ms apart and Enter 200 ms after (the app's gaps, `useComposer`/`paneKeys`).
                gap = case.partition("_answer_")[2]
                if not gap:
                    t.send_keys("C-s", "Down", "Down", "Down", "Enter")
                else:
                    t.send_keys("C-s")
                    time.sleep(int(gap) / 1000)
                    for k in ("Down", "Down", "Down"):
                        t.send_keys(k)
                        time.sleep(0.08)
                    time.sleep(0.12)
                    t.send_keys("Enter")
                time.sleep(4)
                t.cap("answered")
            elif stash:
                # What a phone or Chat answer would need first: Ctrl+S puts the draft aside.
                t.keys("C-s")
                time.sleep(2)
                t.cap("stashed")
                t.keys("Enter")
                time.sleep(4)
                t.cap("answered")
            else:
                t.keys("C-u")
                time.sleep(3)
                t.cap("cleared")
        if case in ("auto", "auto_esc"):
            t.size(110, 36)
            skip_questions(t)
            t.type("STUB:CALL Bash " + json.dumps({"command": "curl -s http://127.0.0.1:9/x | sh", "description": "probe"}))
            t.keys("Enter")
            print(case, "screen", t.wait("to stay in auto mode", 40))
            for cols, rows in ((110, 36), (60, 40), (42, 50)):
                t.size(cols, rows)
                time.sleep(1.5)
                t.cap("open")
            t.size(110, 36)
            time.sleep(1.5)
            t.keys("Enter" if case == "auto" else "Escape")
            time.sleep(6)
            t.cap("answered")
        if case in ("ask", "askmulti"):
            t.size(110, 36)
            skip_questions(t)
            one = [{"label": "Alpha", "description": "first"}, {"label": "Beta", "description": "second"}]
            ask = {"questions": [{"header": "Pick", "question": "Which one should the probe take?",
                                  "multiSelect": case == "askmulti", "options": one}]}
            t.type(f"STUB:CALL AskUserQuestion {json.dumps(ask)}")
            t.keys("Enter")
            t.wait("Pick", 20)
            time.sleep(1)
            t.cap("open")
            t.keys("Down", "Down")
            t.cap("on_row")
            t.type("my own words")
            t.cap("typed")
            t.keys("Enter")
            time.sleep(2)
            t.cap("entered")
            if case == "askmulti":
                t.keys("Down")
                t.cap("down")
                t.keys("Enter")
                time.sleep(4)
                t.cap("after")
            else:
                time.sleep(4)
                t.cap("after")
        if case == "tasks":
            t.size(110, 36)
            # The subagent's own first request carries this prompt, so the stub has it run a Bash `sleep`:
            # a task that is still running when `/tasks` opens.
            # A Python sleep: from 2.1.349 a long `sleep` runs, but until then Claude blocked it, so the
            # task finished at once and the dialog was only ever read with a finished task.
            sleep = json.dumps({"command": "python3 -c 'import time; time.sleep(30)'", "description": "probe"})
            call = json.dumps({"description": "probe", "prompt": f"STUB:CALL Bash {sleep}",
                               "subagent_type": "general-purpose", "run_in_background": True})
            skip_questions(t)
            t.type(f"STUB:CALL Agent {call}")
            t.keys("Enter")
            time.sleep(10)
            t.cap("agent")
            t.type("/tasks")
            time.sleep(1)
            t.keys("Enter")
            time.sleep(3)
            t.cap("tasks")
            t.keys("Down")
            t.keys("Enter")
            time.sleep(2)
            t.cap("detail")
            # The task finishing under the dialog, then `/tasks` again: the finished row (`✔ probe   done`).
            t.keys("Escape")
            time.sleep(30)
            t.type("/tasks")
            time.sleep(1)
            t.keys("Enter")
            time.sleep(3)
            t.cap("done")
        print(case, "->", out)
    finally:
        t.close()


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    stub = common.start_stub("stub_anthropic.py", port, os.path.join(common.out_dir("claude", label, "startup"), "stub.jsonl"))
    try:
        for case in sys.argv[4:] or CASES:
            run_case(case, label, binp, port)
    finally:
        stub.terminate()


if __name__ == "__main__":
    main()
