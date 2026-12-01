"""Cursor: which reset clears the input box (no model turn, nothing billed).

    python3 scripts/verify-cli/cursor/reset.py <label> <bin>

Cursor reads an input chunk of several bytes as text, so the Chat's Ctrl+A
Ctrl+K clears a draft only as two writes (`agentInputWrites`). Cases, each a
draft, a reset, then a bracketed paste of `new words`:

  joined   Ctrl+A Ctrl+K in one write: must leave the draft (the old bug)
  split    the two keys as two writes, as the Chat sends them: an empty box
  multi    the same over a three-line draft: only the cursor's line goes (known gap)
  walk     Ctrl+E, Ctrl+U, Backspace per line, a write each: clears all three

Prints the box after each step; frames land in <label>/reset-<case>/. Needs the
login only to get past the sign-in screen, like `tui_round.py`'s free screens.
"""
import glob
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tui_screens  # noqa: E402

common = tui_screens.common
READY = ["sleep:2", "wait:Plan, search, build anything:40", "sleep:1"]
MULTI = "one\ntwo\nthree"


def paste(text):
    return "type:\x1b[200~" + text + "\x1b[201~"


def keys(data):
    """Each byte its own write, spaced like the app's (24 ms)."""
    return [step for c in data for step in (f"type:{c}", "sleep:0.05")]


CASES = {
    "joined": ("type:old draft", ["type:\x01\x0b"]),
    "split": ("type:old draft", keys("\x01\x0b")),
    "multi": (paste(MULTI), keys("\x01\x0b")),
    "walk": (paste(MULTI), keys("\x05\x15\x7f" * 4)),
}


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    label, binary = sys.argv[1], common.binary(sys.argv[2])
    project = os.path.join(common.OUT, "cursor", "proj-tui")
    for name, (draft, reset) in CASES.items():
        steps = [*READY, draft, "sleep:0.6", "cap:draft", *reset, "sleep:0.6", "cap:reset", paste("new words"), "sleep:0.6", "cap:words"]
        tui_screens.run(label, binary, f"reset-{name}", steps, "shared", project, "main", args=["--trust"])
        for frame in ("draft", "reset", "words"):
            path = glob.glob(os.path.join(common.OUT, "cursor", label, f"reset-{name}", f"{frame}@*.esc"))[0]
            text = re.sub(r"\x1b\[[0-9;:?]*[a-zA-Z]", "", open(path, errors="replace").read())
            print(f"{name} {frame}: {[l.strip() for l in text.splitlines() if l.strip()][3:-2]}")


if __name__ == "__main__":
    main()
