"""Codex's terminal title while an approval waits: what the decision lamp reads around.

    python3 scripts/verify-cli/codex/title.py <label> <bin> <port>
    → tmp/verify-cli/codex/<label>/title/{idle,working,dialog,answered}@CxR.esc,
      titles.txt (every distinct title seen, with the phase and its count)

Offline, as `turn_hooks.py` (the stub's `/v1/responses`, a forced
`require_escalated` shell call, `--no-daemon`, a private `CODEX_HOME`, no
hooks). The pane title (tmux `#{pane_title}`, set by Codex's OSC 0/2) is polled
every 50 ms: at the idle composer, while the call is held at its dialog, and
after the answer. `src/stores/activity.ts` relies on a blocked Codex tab
painting nothing but title repaints (`[ ! ] Action Required` / `[ . ] Action
Required` alternating, a braille frame while working), so a build that put
text on the screen there would keep the tab on "working". Checklist §1.2.
"""
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common  # noqa: E402
import turn_hooks as th  # noqa: E402


def title(t):
    return subprocess.run(t.T + ["display-message", "-p", "-t", "p", "#{pane_title}"],
                          capture_output=True, text=True).stdout.rstrip("\n")


def watch(t, secs, phase, seen, screens=None):
    """Poll the title for `secs`; count distinct ones per phase. With `screens`,
    also record how often the visible text changed (a repaint with text)."""
    end = time.time() + secs
    last = None
    while time.time() < end:
        s = title(t)
        seen.setdefault((phase, s), 0)
        seen[(phase, s)] += 1
        if screens is not None:
            plain = t.plain()
            if last is not None and plain != last:
                screens.append(phase)
            last = plain
        time.sleep(0.05)


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    base = common.out_dir("codex", label, "title")
    log = os.path.join(base, "stub.jsonl")
    stub = common.start_stub("stub_openai.py", port, log)
    home = th.Home(base, port)
    seen, changes = {}, []
    try:
        home.write(os.path.join(base, "dump"), [], [])
        t = common.Tui(base, [binp, "--no-daemon"], home.work, home.env(), size=(110, 36))
        try:
            th.settle(t)
            t.type("hello")
            t.keys("Enter")
            time.sleep(6)
            tools = th.offered(log)
            watch(t, 3, "idle", seen)
            t.cap("idle")
            t.type(th.shell_call(tools, "title-a.txt"))
            t.keys("Enter")
            watch(t, 8, "dialog", seen, changes)
            t.cap("dialog")
            t.keys("Enter")
            watch(t, 5, "answered", seen)
            t.cap("answered")
        finally:
            t.close()
    finally:
        stub.terminate()
    with open(os.path.join(base, "titles.txt"), "w") as f:
        for (phase, s), n in sorted(seen.items()):
            f.write(f"{phase:9} x{n:<4} {s!r}\n")
        f.write(f"screen text changes while the dialog was up: {len(changes)}\n")
    print(open(os.path.join(base, "titles.txt")).read())


if __name__ == "__main__":
    main()
