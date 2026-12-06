"""What `opencode mini` prints into the terminal during and after a turn.

    python3 scripts/verify-cli/opencode/scrollback.py <label> <bin> <port> [mini args…]
    (env: VERBOSITY=low|medium|high sets mini's `session.verbosity` through
    cli.json and OPENCODE_CLI_CONFIG_CONTENT; NO_PLUGIN=1 drops the app's
    session plugin. Pass `--standalone` as the app does: without it mini
    starts a background `opencode serve --service` that outlives the probe.)

The stub model runs a shell tool that sleeps (so a frame lands mid-turn),
then reads a file, then answers. Frames `mid`, `after` (screen) and the
whole pane with its scrollback (`hist-mid.txt`, `hist-after.txt`) go to
tmp/verify-cli/opencode/<label>/scrollback/, and one line per check is
printed: whether each block (`$ …` shell, its output, `→ Read`, the answer,
the turn footer) is in the scrollback mid-turn and after. The marks also
match the prompt's own echo: read the saved text, not only the flags.

Found 2026-12-06 on 2.3.2–2.4.5 (stub, standalone, any verbosity, with or
without the plugin): mini prints the prompt echo, then nothing until the
turn ends, then only the answer and the `Build · … · 10.4s` footer — no
tool line, no shell output.
"""
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common  # noqa: E402
import oc  # noqa: E402

label, binp, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
out = common.out_dir("opencode", label, "scrollback")
home = os.path.join(out, "home")
work = os.path.join(out, "work")
os.makedirs(work, exist_ok=True)
with open(os.path.join(work, "notes.txt"), "w") as f:
    f.write("READMARK line\n")
log = os.path.join(out, "stub.jsonl")
env, _live = oc.home_env(home, oc.stub_config(port, permission={"*": "allow"}))
if os.environ.get("NO_PLUGIN"):  # the same home without the app's session plugin
    common.write_json(os.path.join(home, ".config", "opencode", "opencode.json"), {})
if os.environ.get("VERBOSITY"):  # mini's `session.verbosity` (low by default)
    cli = {"session": {"verbosity": os.environ["VERBOSITY"]}}
    env["OPENCODE_CLI_CONFIG_CONTENT"] = json.dumps(cli)
    common.write_json(os.path.join(home, ".config", "opencode", "cli.json"), cli)
stub = common.start_stub("stub_openai.py", port, log)
t = common.Tui(out, [binp, "mini", "--model", "ollama/stub", *sys.argv[4:]], work, env)


def whole():
    """The pane's scrollback and screen, plain."""
    return subprocess.run(t.T + ["capture-pane", "-p", "-S", "-", "-t", "p"], capture_output=True, text=True).stdout


def report(phase, text):
    marks = {"shell_cmd": "SHELLMARK_CMD", "shell_out": "SHELLMARK_OUT", "read": "notes.txt",
             "answer": "stub answer done", "footer": "Build · stub"}
    seen = {k: (v in text) for k, v in marks.items()}
    print(label, phase, "history", t.history(), json.dumps(seen))


try:
    print(label, "ready", t.wait("Ask anything", 60) or t.wait("oc mini", 5))
    cmd = json.dumps({"command": "echo SHELLMARK_CMD >/dev/null; sleep 8; echo SHELLMARK_OUT", "description": "probe"})
    read = json.dumps({"filePath": "notes.txt"})
    t.type(f"STUB:SEQ shell {cmd} ;; read {read}")
    # A fresh `mini` drops the first Enter for a second or two after drawing
    # (the app's `freshSubmit.ts` retries the same way).
    for _ in range(5):
        t.keys("Enter")
        if t.wait("› STUB", 2):
            break
    time.sleep(4)
    t.cap("mid")
    mid = whole()
    open(os.path.join(out, "hist-mid.txt"), "w").write(mid)
    report("mid", mid)
    t.wait("stub answer done", 40)
    time.sleep(2)
    t.cap("after")
    after = whole()
    open(os.path.join(out, "hist-after.txt"), "w").write(after)
    report("after", after)
    print(label, "requests", len(oc.reqs(log)))
finally:
    t.close()
    stub.terminate()
