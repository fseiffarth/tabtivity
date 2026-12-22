"""What `opencode mini` prints for its own `!` shell mode.

    python3 scripts/verify-cli/opencode/minishell.py <label> <bin> <port> [cols]
    → tmp/verify-cli/opencode/<label>/minishell-<cols>/{shell,after}@<cols>x40.esc, hist.txt

Runs `!` + a command whose output has several lines, one longer than the pane
and a last one without a newline, then an ordinary prompt. Prints the pane
with its scrollback, so two versions compare line for line (2.6.7 says it
keeps `!` output with tools hidden and fixes wrapping, missing newlines and
duplicated streamed lines). The frames go into the parser replay. Run it from
a tab that is not OpenCode.
"""
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oc  # noqa: E402
from oc import common  # noqa: E402

label, binp, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
cols = int(sys.argv[4]) if len(sys.argv) > 4 else 120
out = common.out_dir("opencode", label, f"minishell-{cols}")
home = common.out_dir("opencode", label, f"h-minishell-{cols}")
work = common.out_dir("opencode", label, f"h-minishell-{cols}", "work")
env, _live = oc.home_env(home, oc.stub_config(port, permission={"*": "allow"}))
stub = common.start_stub("stub_openai.py", port, os.path.join(out, "stub.jsonl"))
t = common.Tui(out, [binp, "mini", "--model", "ollama/stub", "--standalone"], work, env, size=(cols, 40))
try:
    print(label, cols, "ready", t.wait("ctrl+p", 60))
    time.sleep(3)
    t.type("!")
    time.sleep(1)
    t.type("seq -f 'SHMARK%g' 1 4; printf 'LONGMARK %0150d END\\n' 7; printf NOEOL")
    for _ in range(5):
        t.keys("Enter")
        if t.wait("NOEOL\n", 8):
            break
    time.sleep(6)
    t.cap("shell")
    t.type("Say hi.")
    for _ in range(5):
        t.keys("Enter")
        if t.wait("stub answer done", 8):
            break
    time.sleep(5)
    t.cap("after")
    text = subprocess.run(t.T + ["capture-pane", "-p", "-S", "-", "-t", "p"], capture_output=True, text=True).stdout
    open(os.path.join(out, "hist.txt"), "w").write(text)
    print(label, cols, json.dumps([line.rstrip() for line in text.split("\n") if line.strip()]))
finally:
    t.close()
    stub.terminate()
