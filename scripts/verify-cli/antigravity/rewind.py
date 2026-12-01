"""Antigravity's double Esc (1.5.19+) and saved-conversation commands, offline.

    python3 scripts/verify-cli/antigravity/rewind.py <label> <bin> <port> [cols]
    → tmp/verify-cli/antigravity/<label>/rewind<cols>/*.esc, compact.txt

Since 1.5.19 Esc Esc on an empty prompt opens a rewind picker (inline) or the
transcript mode (full screen; only inline is run here). The app's Stop is one
Esc, so a Stop pressed twice, or as the turn ends, could reach it. After
two turns this presses, each followed by the Chat's send (Ctrl-A Ctrl-K, one bracketed paste,
Enter 0.4 s later) and whether the stub got that prompt:

* `late`  one Esc on the idle prompt, 1.5 s, the send
* `twice` Esc, 300 ms, Esc on the idle prompt (the picker), the send
* `hold`  Esc on a turn the stub holds, 300 ms, Esc, the send
* `busy`  the same with the second Esc 3 s later

Then, after the CLI quit: `agy conversations list` and `compact --yes` (1.5.20),
the conversations folder before and after, the newest model the app's store
read takes from each database (`google_chat::agy_model`), a `--conversation`
resume of the compacted one, `compact --undo`, and `-p --conversation` on an
unknown id (exit code). A version without the commands prints its error.
"""
import json
import os
import sqlite3
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from agy import Agy, common  # noqa: E402

if len(sys.argv) < 4:
    sys.exit(__doc__)
label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
cols = int(sys.argv[4]) if len(sys.argv) > 4 else 100
name = f"rewind{cols}"
r = Agy(label, name, port, binp, size=(cols, 32))
log = os.path.join(r.out, "stub.jsonl")


def reached(mark):
    return f"STUBMARK-{mark}" in open(log).read()


def chat_send(case, text):
    """The Chat's write: bracketed paste, then Enter 0.4 s later."""
    r.keys("C-a", "C-k", pause=0.05)
    r.type(f"\x1b[200~{text} STUBMARK-{case.upper()}\x1b[201~")
    r.keys("Enter")
    time.sleep(4)
    r.cap(f"{case}_sent")
    print(f"{label} {cols} {case}: prompt reached the model: {reached(case.upper())}")


def settle():
    """Back to an idle prompt whatever is open: at most one Esc."""
    if "? for shortcuts" not in r.plain():
        r.keys("Escape")
        time.sleep(1.5)


try:
    r.first_run()
    r.wait("? for shortcuts")
    time.sleep(2)
    for i in range(2):
        r.type(f"probe turn {i}")
        r.keys("Enter")
        r.wait("stub answer done", 12)
        time.sleep(3)
    r.keys("Escape")
    time.sleep(1.5)
    r.cap("late")
    chat_send("late", "after one Esc")
    settle()
    r.keys("Escape")
    time.sleep(0.3)
    r.keys("Escape")
    time.sleep(1.5)
    r.cap("twice")
    chat_send("twice", "after two Esc")
    r.cap("twice_after")
    settle()
    for case, gap in (("hold", 0.3), ("busy", 3)):
        r.type("STUB:SLOW 25 held turn")
        r.keys("Enter")
        time.sleep(3)
        r.cap(f"{case}_working")
        r.keys("Escape")
        time.sleep(gap)
        r.cap(f"{case}_esc1")
        r.keys("Escape")
        time.sleep(1.5)
        r.cap(f"{case}_esc2")
        chat_send(case, "after a stop")
        settle()
finally:
    r.close()
time.sleep(2)

store = os.path.join(r.home, ".gemini", "antigravity-cli")
conv = os.path.join(store, "conversations")


def run(*args):
    stub = common.start_stub("stub_gemini.py", port + 1, os.path.join(r.out, "cmd-stub.jsonl"))
    env = common.clean_environ({**r.env, "GOOGLE_GEMINI_BASE_URL": f"http://127.0.0.1:{port + 1}"})
    p = subprocess.run([binp, *args], cwd=r.work, env=env, capture_output=True, text=True, timeout=60,
                       stdin=subprocess.DEVNULL)
    stub.terminate()
    time.sleep(0.5)
    text = f"$ agy {' '.join(args)}  (exit {p.returncode})\n{p.stdout}{p.stderr}"
    with open(os.path.join(r.out, "compact.txt"), "a") as f:
        f.write(text + "\n")
    print(text[:1600])
    return p


def state(tag):
    print(f"-- {tag}")
    for base, _, files in sorted(os.walk(conv)):
        for f in sorted(files):
            p = os.path.join(base, f)
            line = f"   {os.path.relpath(p, conv)} {os.path.getsize(p)}"
            if f.endswith(".db"):
                try:
                    c = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
                    rows = c.execute("SELECT count(*), max(length(data)) FROM gen_metadata").fetchone()
                    from_row = c.execute("SELECT data FROM gen_metadata ORDER BY idx DESC LIMIT 1").fetchone()
                    steps = c.execute("SELECT count(*) FROM steps WHERE step_type IN (14, 15) AND status = 3").fetchone()
                    tables = [t[0] for t in c.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")]
                    c.close()
                    line += f" gen_metadata={rows} steps={steps[0]} model={model(from_row[0]) if from_row else None} tables={tables}"
                except sqlite3.Error as e:
                    line += f" {e}"
            print(line)


def model(data):
    """Field 3 → 28, as `google_chat::agy_model` walks it."""
    for want in (3, 28):
        i, hit = 0, None
        while i < len(data) and hit is None:
            key, i = varint(data, i)
            num, wire = key >> 3, key & 7
            if wire == 0:
                _, i = varint(data, i)
            elif wire == 2:
                n, i = varint(data, i)
                if num == want:
                    hit = data[i:i + n]
                i += n
            elif wire in (1, 5):
                i += 8 if wire == 1 else 4
            else:
                return None
        if hit is None:
            return None
        data = hit
    return data.decode("utf-8", "replace")


def varint(b, i):
    n = shift = 0
    while True:
        c = b[i]
        i += 1
        n |= (c & 0x7F) << shift
        shift += 7
        if not c & 0x80:
            return n, i


state("before")
run("conversations", "list")
run("conversations", "compact", "--dry-run")
ids = sorted(f[:-3] for f in os.listdir(conv) if f.endswith(".db"))
main = max(ids, key=lambda i: os.path.getsize(os.path.join(conv, f"{i}.db"))) if ids else None
# A conversation modified in the last ten minutes is skipped.
for f in os.listdir(conv):
    os.utime(os.path.join(conv, f), (time.time() - 7200,) * 2)
run("conversations", "compact", "--yes", *([main] if main else []))
state("compacted")
if main:
    x = Agy(label, f"{name}-resume", port + 2, binp, args=["--conversation", main], home=r.home, size=(cols, 32))
    time.sleep(6)
    x.cap("resumed")
    print(label, "resume after compact shows the history:", "probe turn" in x.plain())
    x.type("turn after compact STUBMARK-COMPACTED")
    x.keys("Enter")
    time.sleep(5)
    x.cap("resumed_turn")
    x.close()
    time.sleep(1)
    state("resumed and one more turn")
    run("conversations", "compact", "--undo", "--yes", main)
    state("undone")
run("-p", "hello", "--conversation", "00000000-1234-4234-8234-0123456789ab")
