"""OpenCode's way back to an earlier prompt, as the Chat's message edit walks it.

    python3 scripts/verify-cli/opencode/rewind.py <label> <bin> <port> [case ...]
    → tmp/verify-cli/opencode/<label>/rewind/{<case>*.esc,<case>.json,result.json}

Each case plays a conversation against the stub in a git folder, runs the app's
own `openCodeRewind` over the pane (`parsers/opencodeRewind.probe.ts`), then
sends an edited prompt with the Chat's writes. Printed per case: the walk's
answer, the prompts of the session the tab's plugin records afterwards, the
prompts the model got, and the folder's files.

Cases: `newest first dup-old dup-new multi long tall` (120, 60 and 42 columns
via `<case>@60`, `<case>@42`, a sidebar's 200 via `@200`), `far` (16 prompts,
the second), `compact` (a `/compact` and a `!` shell command between), `resumed`
(relaunched with `--session`, so only the newest messages are loaded), `twice`
(a second walk in the fork), `relaunch` (the fork reopened with the recorded
id), `missing` and `busy` (nothing may change), `mini` (no such command) and
`undo` (the control: `/undo` takes the file back, the fork does not).
Run it outside an OpenCode tab (chat_send.py's note).
"""
import json
import os
import sqlite3
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oc  # noqa: E402
from oc import common  # noqa: E402

SIZES = {"120": (120, 40), "60": (60, 30), "42": (42, 24), "200": (200, 50)}
# openCodeBoxReset. On Windows fewer lines: 32 took 0.3 to 3 s there (reset_lag.py), so
# the Chat's Enter 200 ms after the paste can miss it. This probe is about the walk.
RESET = "\x05\x15\x7f" * (4 if os.name == "nt" else 32) + "\x01\x0b"
LONG = ("a very long prompt that goes on about nothing at all until it is wider than any dialog can show it "
        "in one row of the picker, and then some more words")
TALL = "\n".join(f"tall line {n}" for n in range(1, 61))
WRITE = 'STUB:CALL write {"path":"made.txt","content":"by agent"}'
EDIT = 'STUB:CALL write {"path":"kept.txt","content":"changed by agent"}'
MIX = ["say ALPHA", "same words", "same words", "line one\nline two", LONG, WRITE, EDIT, "newest prompt"]
# case → (prompts, index of the one edited)
CASES = {
    "newest": (MIX, 7), "first": (MIX, 0), "dup-old": (MIX, 1), "dup-new": (MIX, 2), "multi": (MIX, 3), "long": (MIX, 4),
    "tall": (["say ALPHA", TALL, WRITE], 1),
    "far": ([f"prompt number {n}" for n in range(1, 17)], 1),
    "compact": (["say ALPHA", "same words", "/compact", "!echo hi", "same words", "newest prompt"], 1),
    "resumed": (MIX, 0), "twice": (MIX, 4), "relaunch": (MIX, 3),
    "missing": (MIX, 3), "busy": (MIX, 3), "mini": (["say ALPHA", "newest prompt"], 0), "undo": (["say ALPHA", EDIT], 1),
}
DEFAULT = [*CASES, *(f"{c}@{w}" for w in ("60", "42") for c in ("first", "dup-old", "multi", "long", "far")), "dup-old@200"]


def send(t, text):
    """agentInputWrites(text, true, "opencode") for text with no `@`; a `!`
    command is typed, since only a key opens shell mode."""
    ws = [RESET, *text, "\r"] if text[0] in "!/" else [RESET, f"\x1b[200~{text}\x1b[201~", "\r"]
    for i, w in enumerate(ws):
        if i + 1 == len(ws) and os.name == "nt":
            drawn(t)
        t.write(w)
        time.sleep(0.2 if i + 2 == len(ws) else 0.03)


def drawn(t, secs=8):
    """Until the screen stood still for a second."""
    end, last, since = time.time() + secs, t.plain(), time.time()
    while time.time() < end and time.time() - since < 1.0:
        time.sleep(0.1)
        now = t.plain()
        if now != last:
            last, since = now, time.time()


def busy(t):
    p = t.plain()
    return any(s in p for s in ("esc interrupt", "esc stop", "esc again"))


def settle(t, secs=30):
    """Idle for a second on end: the row shows a turn only a moment after its Enter."""
    t0 = quiet = time.time()
    while time.time() - quiet < 1.0 and time.time() - t0 < secs:
        if busy(t):
            quiet = time.time()
        time.sleep(0.1)


def prompts(home, live):
    """The recorded session, and what each session's user rows say."""
    c = sqlite3.connect(f"file:{home}/.local/share/opencode/opencode.db?mode=ro".replace("\\", "/"), uri=True)
    out = {}
    if not c.execute("select 1 from sqlite_master where name='session_v2'").fetchone():
        return None, out
    for sid, parent, fork in c.execute("select id, parent_id, fork_session_id from session_v2 order by time_created"):
        rows = c.execute("select data from session_message where session_id=? and type='user' order by seq", (sid,))
        out[sid] = {"parent": parent, "fork_of": fork, "prompts": [json.loads(d)["text"] for (d,) in rows]}
    rec = os.path.join(live, oc.UID)
    return (open(rec).read().strip() if os.path.exists(rec) else None), out


def say(t, home, live, text):
    """`send`, then on Windows Enter again while the store has no new prompt:
    the Enter gets lost there (`drawn`), which is not what this probe checks."""
    stored = lambda: sum(len(x["prompts"]) for x in prompts(home, live)[1].values())  # noqa: E731
    before = stored()
    send(t, text)
    settle(t)
    for _ in range(4 if os.name == "nt" and text[0] not in "!/" else 0):
        if stored() > before:
            return
        t.write("\r")
        time.sleep(1)
        settle(t)


def walk(t, out, case, target):
    done = os.path.join(out, f"{case}.json")
    env = dict(os.environ, VERIFY_TMUX_SOCK=t.sock, VERIFY_TARGET=json.dumps(target), VERIFY_RESULT=done)
    if os.path.exists(done):
        os.remove(done)
    run = subprocess.run([*common.node_tool("vitest", "vitest.mjs"), "run", "--config",
                          os.path.join(common.ROOT, "scripts", "verify-cli", "parsers", "vitest.config.mts"), "opencodeRewind"],
                         cwd=common.ROOT, env=env, capture_output=True, text=True)
    if not os.path.exists(done):
        return {"failed": run.stdout[-800:]}
    d = json.load(open(done))
    return {**d["result"], "ms": d["ms"]}


def play(label, binp, port, log, spec):
    case, _, width = spec.partition("@")
    texts, at = CASES[case]
    out = common.out_dir("opencode", label, "rewind")
    home = common.out_dir("opencode", label, f"h-rewind-{spec}-{int(time.time())}")
    work = common.out_dir("opencode", label, os.path.basename(home), "work")
    with open(os.path.join(work, "kept.txt"), "w") as f:
        f.write("original")
    git = ["git", "-C", work, "-c", "user.name=probe", "-c", "user.email=probe@example.invalid", "-c", "core.hooksPath=/dev/null"]
    for a in (["init", "-q"], ["add", "."], ["commit", "-qm", "start"]):
        subprocess.run(git + a, check=True)
    # Only the stub may answer: a prompt sent before the stub's model is up opens
    # the free-model picker, and the next one goes to a hosted model.
    env, live = oc.home_env(home, oc.stub_config(port, enabled_providers=["ollama"]))
    env.update({k: "http://127.0.0.1:9" for k in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy")})
    env.update({"NO_PROXY": "127.0.0.1,localhost", "no_proxy": "127.0.0.1,localhost"})
    args = ["mini", "--model", "ollama/stub", "--standalone"] if case == "mini" else ["--standalone"]
    size = SIZES[width or "120"]
    tui = lambda extra=(): common.Tui(out, [binp, *args, *extra], work, env, size=size)  # noqa: E731
    t = tui()
    r = {}
    try:
        r["ready"] = t.wait("Ask anything", 30) and t.wait("stub" if size[0] < 60 else "· stub", 30)
        time.sleep(2)
        if not r["ready"]:
            t.cap(f"{spec}_not_ready")
            return r
        for n, text in enumerate(texts):
            say(t, home, live, text)
            if n == 0 and not any(x["prompts"] for x in prompts(home, live)[1].values()):
                send(t, text)  # a slow start took the first one's keys
                settle(t)
        if case == "resumed":
            sid = prompts(home, live)[0]
            t.close()
            time.sleep(1)
            t = tui(["--session", sid])
            t.wait("newest prompt", 30)
            time.sleep(2)
        # What the transcript has: neither /compact nor a shell command is a prompt.
        said = [(i, x) for i, x in enumerate(texts) if x[0] not in "!/"]
        target = {"text": texts[at], "later": [x for i, x in said if i > at]}
        if case == "missing":
            target["text"] = "never said"
        if case == "busy":
            send(t, "STUB:SLOW 60 hold")
            time.sleep(1.5)
        t.cap(f"{spec}_before")
        was = prompts(home, live)
        files = lambda: {n: open(os.path.join(work, n)).read() for n in sorted(os.listdir(work)) if n != ".git"}  # noqa: E731
        r["files_before"] = files()
        if case == "undo":
            send(t, "/undo")
            time.sleep(3)
            t.cap(f"{spec}_after")
            return {**r, "files_after": files()}
        r["walk"] = walk(t, out, spec, target)
        t.cap(f"{spec}_after")
        r["files_after"] = files()
        if not r["walk"].get("ok"):
            r["unchanged"] = prompts(home, live) == was or case == "busy"
            return r
        say(t, home, live, "EDITED prompt")
        if case == "twice":
            r["walk2"] = walk(t, out, f"{spec}2", {"text": texts[2], "later": [texts[3], "EDITED prompt"]})
            say(t, home, live, "EDITED again")
        t.cap(f"{spec}_next")
        rec, stores = prompts(home, live)
        kept = [x for i, x in said if i < (2 if case == "twice" else at)]
        now = stores[rec]
        r["recorded_moved"] = rec != was[0]
        r["branch_only"] = now["prompts"] == kept + ["EDITED again" if case == "twice" else "EDITED prompt"]
        r["parent"], r["old_kept"] = now["parent"], stores[was[0]] == was[1][was[0]]
        reqs = [q for q in oc.reqs(log) if "EDITED" in q.get("prompt", "") and q.get("tools")]
        r["model_got_dropped"] = texts[-1] in reqs[-1]["user_text"] if reqs else None
        r["files_end"] = files()
        if case == "relaunch":
            t.close()
            time.sleep(1)
            t = tui(["--session", rec])
            r["reopened"] = t.wait("EDITED prompt", 20) and "newest prompt" not in t.plain()
            t.cap(f"{spec}_reopened")
        r["home"] = os.path.basename(home)
        return r
    finally:
        t.close()


def main():
    label, binp, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
    out = common.out_dir("opencode", label, "rewind")
    log = os.path.join(out, f"stub-{port}.jsonl")  # cases may run side by side
    if os.path.exists(log):
        os.remove(log)
    stub = common.start_stub("stub_openai.py", port, log)
    result = {}
    try:
        for spec in sys.argv[4:] or DEFAULT:
            result[spec] = play(label, binp, port, log, spec)
            print(spec, json.dumps(result[spec]), flush=True)
    finally:
        with open(os.path.join(out, "result.json"), "w") as f:
            json.dump(result, f, indent=1)
        stub.terminate()


if __name__ == "__main__":
    main()
