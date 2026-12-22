"""Screens Claude 2.1.354 added around a start, offline against a stub.

    python3 scripts/verify-cli/claude/resume_open.py <label> <claude-bin> <port> [case ...]
    → tmp/verify-cli/claude/<label>/resume_open/<case>/*.esc, result.txt

No login, no paid turn: a scratch HOME with an `apiKeyHelper`, `stub_anthropic.py`
on `<port>`, the work folder trusted. Cases (default: all):

  open     2.1.354's "notice when you resume a conversation in a terminal while it's
           still open in … another terminal": tab A runs `--session-id <id>` and answers
           one turn, then B starts `--resume <id>` (the app's restore and continue argv)
           while A is still open. Frames of B at 110 and 60 columns; then B is sent a
           prompt the way a tab sends its first line (text, Enter) and `result.txt` says
           whether the stub saw it: whether the notice is a line or a question that eats
           the Enter.
  closed   the same with A quit first (`/exit`): the restore after a restart, the baseline.
  memory   2.1.354's start-up warning when auto memory's `MEMORY.md` is over 200 lines:
           the first screen, and whether a first prompt typed at once still goes.
  effort   2.1.354's Shift+Up/Down effort keys on `--model claude-opus-5-6` and
           `claude-opus-5-5`: the footer before, after S-Up, after S-Down S-Down.

The tab variables are unset (common.Tui).
"""
import json
import os
import sys
import time
import uuid

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

CASES = ["open", "closed", "memory", "effort"]


def project_slug(path):
    """Claude's folder name for a project under ~/.claude/projects: every non-alphanumeric becomes '-'."""
    return "".join(c if c.isalnum() else "-" for c in path)


def setup(out, port):
    home = os.path.join(out, "home")
    work = os.path.join(out, "work")
    os.makedirs(os.path.join(home, ".claude"), exist_ok=True)
    os.makedirs(work, exist_ok=True)
    common.write_json(os.path.join(home, ".claude", "settings.json"), {"apiKeyHelper": "echo sk-ant-stub-key"})
    common.write_json(os.path.join(home, ".claude.json"), {
        "hasCompletedOnboarding": True, "theme": "dark", "numStartups": 5,
        "projects": {work: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}}})
    env = common.scratch_env(home, {
        "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{port}",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        "DISABLE_AUTOUPDATER": "1",
        "CLAUDE_CODE_MAX_RETRIES": "0",
    })
    return home, work, env


def stub_saw(log, word):
    try:
        with open(log, encoding="utf-8", errors="replace") as f:
            return word in f.read()
    except OSError:
        return False


def both_widths(t, name):
    t.cap(name)
    t.size(60, 30)
    t.cap(name)
    t.size(110, 36)


def run_case(case, label, binp, port, log):
    out = common.out_dir("claude", label, "resume_open", case)
    home, work, env = setup(out, port)
    result = []
    tuis = []
    try:
        if case in ("open", "closed"):
            sid = str(uuid.uuid4())
            a = common.Tui(out, [binp, "--model", "claude-stub", "--session-id", sid], work, env, size=(110, 36))
            tuis.append(a)
            time.sleep(10)
            a.type("first turn MARKA")
            a.keys("Enter")
            time.sleep(6)
            a.cap("a_answered")
            if case == "closed":
                a.type("/exit")
                time.sleep(1)
                a.keys("Enter")
                time.sleep(4)
                a.cap("a_exited")
            b = common.Tui(out, [binp, "--model", "claude-stub", "--resume", sid], work, env, size=(110, 36))
            tuis.append(b)
            time.sleep(10)
            both_widths(b, "b_first")
            b.type("second turn MARKB")
            b.keys("Enter")
            time.sleep(6)
            b.cap("b_sent")
            result.append(f"b prompt reached the stub: {stub_saw(log, 'MARKB')}")
            if case == "open":
                a.cap("a_after")
        elif case == "memory":
            mem = os.path.join(home, ".claude", "projects", project_slug(work), "memory")
            os.makedirs(mem, exist_ok=True)
            with open(os.path.join(mem, "MEMORY.md"), "w") as f:
                f.write("# Memory\n" + "".join(f"- line {i}\n" for i in range(260)))
            t = common.Tui(out, [binp, "--model", "claude-stub"], work, env, size=(110, 36))
            tuis.append(t)
            time.sleep(10)
            both_widths(t, "first")
            t.type("memory turn MARKM")
            t.keys("Enter")
            time.sleep(6)
            t.cap("sent")
            result.append(f"prompt reached the stub: {stub_saw(log, 'MARKM')}")
        elif case == "effort":
            for model in ("claude-opus-5-6", "claude-opus-5-5"):
                t = common.Tui(out, [binp, "--model", model], work, env, size=(110, 36))
                tuis.append(t)
                time.sleep(10)
                t.cap(f"{model}_first")
                t.keys("S-Up")
                time.sleep(1.5)
                t.cap(f"{model}_up")
                t.keys("S-Down", "S-Down")
                time.sleep(1.5)
                t.cap(f"{model}_down2")
                t.close()
        with open(os.path.join(out, "result.txt"), "w") as f:
            f.write("\n".join(result) + "\n")
        print(case, "->", out, *result)
    finally:
        for t in tuis:
            t.close()


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    log = os.path.join(common.out_dir("claude", label, "resume_open"), "stub.jsonl")
    stub = common.start_stub("stub_anthropic.py", port, log)
    try:
        for case in sys.argv[4:] or CASES:
            run_case(case, label, binp, port, log)
    finally:
        stub.terminate()


if __name__ == "__main__":
    main()
