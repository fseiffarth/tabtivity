"""Mistral Vibe: the app's session hook and per-tab resume, offline.

Usage: resume.py <label> <vibe-bin> <port>

Runs the app's own hook (`posix_hook_script_body` and the `hooks.toml` block
`agent_session` registers, written by the ignored test
`writes_the_vibe_hook_for_a_probe`, so the probe always loads what the app
writes today) in a scratch `VIBE_HOME` whose provider is `stub_openai.py`.
Two tabs of one folder each take a prompt; each must record its own session,
the store must hold `logs/session/unified/<id>/CURRENT` for it (what
`vibe_session_exists` checks before a resume), and a relaunch with
`--resume <id>` must come back in that tab's own conversation. A `vibe -p`
run from the tab's bash tool must move neither record, a `/clear` moves the
record at its next prompt, and the turn record reads `done` after a turn and
`idle` once the window closed (`session_end`).
A tab closed before its first prompt saves nothing, so a relaunch on the same
`--session-id <key>` is not refused, while `--resume <key>` on it fails
(the app pins a Vibe tab's own key from its first launch and resumes only a
saved one). Also: `VIBE_ACTIVE_MODEL` picks the model the request names (how a tab's model
choice reaches Vibe), and the user-level `.vibe/AGENTS.md` (`agent_hint`'s
instructions file) reaches the model. Prints PASS/FAIL per check.

`VIBE_ENABLE_UPDATE_CHECKS=false` is set as the fence sets it: without it an
older Vibe's second start opens on its "new release" dialog, and the prompt
lands there.

The tab variables are set to made-up keys for these launches (every other
probe unsets them): the hook writes only into the scratch home's record
folder, never the app's.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402

if len(sys.argv) != 4:
    sys.exit(__doc__)
label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
base = common.out_dir("vibe", label, "resume")
shutil.rmtree(base, ignore_errors=True)
# A fresh home per run: Vibe leaves read-only files in its plugin cache.
home = common.out_dir("vibe", label, "resume", "home")
vibe, work, live = os.path.join(home, ".vibe"), os.path.join(home, "work"), os.path.join(home, "live")
for d in (vibe, work, live):
    os.makedirs(d, exist_ok=True)
script = os.path.join(home, "hooks dir", f"{common.SLUG}_hook.sh")
os.makedirs(os.path.dirname(script), exist_ok=True)

with open(os.path.join(vibe, "config.toml"), "w") as f:
    f.write(f'active_model = "stub"\n\n[[providers]]\nname = "stub"\napi_base = "http://127.0.0.1:{port}/v1"\n'
            'api_key_env_var = ""\napi_style = "openai"\nbackend = "generic"\n')
    for name in ("stub", "stub-two"):
        f.write(f'\n[[models]]\nname = "{name}"\nprovider = "stub"\nalias = "{name}"\ntemperature = 0.2\n'
                'input_price = 0.0\noutput_price = 0.0\n')
with open(os.path.join(vibe, "AGENTS.md"), "w") as f:
    f.write("STUBMARK-VIBEHINT: a user-level instruction.\n")

r = subprocess.run(
    ["cargo", "test", "-q", "-p", common.SLUG, "--no-default-features", "--lib", "writes_the_vibe_hook_for_a_probe",
     "--", "--ignored"],
    cwd=common.ROOT, capture_output=True, text=True,
    env=common.clean_environ({"VIBE_PROBE_SCRIPT": script, "VIBE_PROBE_LIVE": live, "VIBE_PROBE_HOME": vibe}))
if r.returncode != 0 or not os.path.exists(script):
    sys.exit("could not write the hook:\n" + r.stdout[-2000:] + r.stderr[-2000:])

UID_VAR, AGENT_VAR = common.ENV_PREFIX + "TAB_UID", common.ENV_PREFIX + "TAB_AGENT"
# The turn word each tab's record held at the end of its last launch's steps,
# before the window closed (closing fires `session_end`, which writes `idle`).
at_end = {}
TABS = {k: f"{n}0000000-0000-4000-8000-00000000000{n}" for n, k in enumerate("ABCDE", 1)}
stub_log = os.path.join(base, "stub.jsonl")
stub = common.start_stub("stub_openai.py", port, stub_log)
results = []


def check(name, ok, detail=""):
    results.append((name, ok))
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  ({detail})" if detail else ""))


def record(tab):
    try:
        return open(os.path.join(live, TABS[tab])).read().strip()
    except OSError:
        return None


def turn_word(tab):
    try:
        return open(os.path.join(live, TABS[tab] + ".turn")).read().split()[0]
    except (OSError, IndexError):
        return None


def requests():
    try:
        return [json.loads(line) for line in open(stub_log) if line.startswith("{\"path\"")]
    except OSError:
        return []


def launch(tab, args, steps, name=None, extra=None):
    """One launch of `tab`: `steps` are prompts, `key:K` or `sleep:N`. Returns the last screen."""
    env = common.scratch_env(home, {"VIBE_HOME": vibe, "VIBE_ENABLE_UPDATE_CHECKS": "false", UID_VAR: TABS[tab], AGENT_VAR: "vibe",
                                    common.ENV_PREFIX + "PROJECT_DIR": work,
                                    "PATH": os.environ.get("PATH", "/usr/bin:/bin"), **(extra or {})})
    t = common.Tui(common.out_dir("vibe", label, "resume", name or tab), [binp, *args], work, env,
                   size=(110, 36), keep=40)
    try:
        for _ in range(120):
            s = t.plain()
            if "trust" in s.lower() and ("folder" in s.lower() or "directory" in s.lower()):
                t.keys("Enter")
            time.sleep(0.5)
            if (">" in s and "─" in s and "trust" not in s.lower()
                    and "Initializing…" not in s and "Resuming session…" not in s):
                break
        time.sleep(2)
        t.cap("start")
        for s in steps:
            if s.startswith("wait:"):
                t.wait(s[5:], 60)
            elif s.startswith("sleep:"):
                time.sleep(float(s[6:]))
            elif s.startswith("key:"):
                t.keys(s[4:])
                time.sleep(3)
            else:
                t.type(s)
                t.wait(s, 2)
                t.keys("Enter")
                time.sleep(7)
        t.cap("end")
        at_end[tab] = turn_word(tab)
        return t.plain()
    finally:
        t.close()
        time.sleep(1)


try:
    launch("A", [], ["alpha one"])
    launch("B", [], ["beta one"])
    a, b = record("A"), record("B")
    check("each tab records its own session", bool(a and b and a != b), f"A={a} B={b}")
    unified = os.path.join(vibe, "logs", "session", "unified")
    check("the store holds unified/<id>/CURRENT for both",
          all(os.path.isfile(os.path.join(unified, i or "-", "CURRENT")) for i in (a, b)),
          ", ".join(sorted(os.listdir(unified))) if os.path.isdir(unified) else "no unified store")
    check("a finished turn leaves done", at_end.get("A") == "done" and at_end.get("B") == "done",
          f"A={at_end.get('A')} B={at_end.get('B')}")
    check("closing the window leaves idle", turn_word("A") == "idle" and turn_word("B") == "idle",
          f"A={turn_word('A')} B={turn_word('B')}")
    hinted = [q for q in requests() if "STUBMARK-VIBEHINT" in q.get("marks", [])]
    check("the user-level .vibe/AGENTS.md reaches the model", bool(hinted), f"{len(hinted)} of {len(requests())}")

    screen = launch("A", ["--resume", a or "-"], ["alpha two"], name="A2")
    check("tab A comes back in its own session", "alpha one" in screen and "beta one" not in screen)
    check("a prompt in the resumed session keeps the record", record("A") == a, f"now {record('A')}")
    screen = launch("B", ["--resume", b or "-"], ["sleep:1"], name="B2")
    check("tab B comes back in its own session", "beta one" in screen and "alpha one" not in screen)

    before = (record("A"), record("B"))
    bash = json.dumps({"command": f"{binp} -p 'nested hi'"})
    launch("A", ["--resume", a or "-"], [f"STUB:CALL bash {bash}", "key:Enter", "sleep:12"], name="A3")
    check("a vibe -p from the tab's bash tool moves no record", (record("A"), record("B")) == before,
          f"A={record('A')}")

    launch("A", ["--resume", a or "-"], ["/clear", "after clear"], name="A4")
    check("a /clear moves the record at its next prompt", bool(record("A")) and record("A") != a,
          f"{a} -> {record('A')}")

    n = len(requests())
    launch("B", [], ["model check", "wait:stub answer done"], name="B3", extra={"VIBE_ACTIVE_MODEL": "stub-two"})
    models = sorted({q.get("model") for q in requests()[n:]} - {None})
    check("VIBE_ACTIVE_MODEL picks the model the request names", models == ["stub-two"], f"{models}")

    # 3.2.3 `--session-id <UUID>`: a launcher picks the new session's ID. Skipped on an older binary.
    if "--session-id" in subprocess.run([binp, "--help"], capture_output=True, text=True,
                                        env=common.scratch_env(home, {"VIBE_HOME": vibe, "PATH": os.environ.get("PATH", "/usr/bin:/bin")})).stdout:
        sid = "c0c0c0c0-0000-4000-8000-0000000000c3"
        launch("C", ["--session-id", sid], ["gamma one"], name="C")
        check("--session-id: the hook records the ID the launch chose", record("C") == sid, f"C={record('C')}")
        check("--session-id: the store holds unified/<id>/CURRENT",
              os.path.isfile(os.path.join(vibe, "logs", "session", "unified", sid, "CURRENT")))
        screen = launch("C", ["--resume", sid], ["sleep:1"], name="C2")
        check("--session-id: --resume <id> comes back in it", "gamma one" in screen and "alpha one" not in screen)
        launch("C", ["--session-id", sid], ["sleep:1"], name="C3")
        # The refusal shows only in the first frame ("Failed to initialize: session/start failed: [conflict]
        # Session already exists"), then an empty session opens under another ID.
        frame = open(os.path.join(base, "C3", "start" + "@110x36.esc"), errors="replace").read()
        check("--session-id: refused once a saved session has the ID", "Session already exists" in frame.replace("\n", " "))

        # A tab closed before its first prompt. The app pins a Vibe tab to its own key at its first launch
        # (`--session-id <key>`, services::agent_session `resolve_vibe_session_impl`), so what such a tab
        # leaves on disk decides which flag a relaunch may pass without meeting the refusal above.
        unified = os.path.join(vibe, "logs", "session", "unified")

        def frame(name, which="start"):
            raw = open(os.path.join(base, name, which + "@110x36.esc"), errors="replace").read()
            return re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", raw).replace("\n", " ")

        d, e = TABS["D"], TABS["E"]
        launch("D", ["--session-id", d], ["sleep:1"], name="D1")
        check("closed before the first prompt: Vibe saved no session under the key",
              not os.path.exists(os.path.join(unified, d)) and record("D") is None,
              f"record={record('D')} turn={turn_word('D')}")
        launch("D", ["--session-id", d], ["sleep:1"], name="D2")
        check("closed before the first prompt: --session-id <key> is accepted again",
              "Session already exists" not in frame("D2") and not os.path.exists(os.path.join(unified, d)))
        screen = launch("D", ["--resume", d], ["sleep:1"], name="D3")
        check("closed before the first prompt: --resume <key> fails (never send it before the session is saved)",
              "Session not found" in frame("D3") + screen)
        launch("D", ["--session-id", d], ["delta one"], name="D4")
        check("a prompt in the pinned session saves it under the key and the hook records it",
              record("D") == d and os.path.isfile(os.path.join(unified, d, "CURRENT")), f"D={record('D')}")
        launch("D", ["--session-id", d], ["sleep:1"], name="D5")
        check("--session-id <key> is refused once the session is saved (resume it instead)",
              "Session already exists" in frame("D5"))
        screen = launch("D", ["--resume", d], ["sleep:1"], name="D6")
        check("the pinned tab comes back in its own session on --resume <key>", "delta one" in screen and "alpha one" not in screen)

        # Vibe's own "the ID is taken" is any `unified/<key>` entry, even an empty or half-written one; --resume wants CURRENT.
        os.makedirs(os.path.join(unified, e))
        launch("E", ["--session-id", e], ["sleep:1"], name="E1")
        check("a half-written unified/<key> folder refuses --session-id too", "Session already exists" in frame("E1"))
        screen = launch("E", ["--resume", e], ["sleep:1"], name="E2")
        check("...and does not resume either (so such a tab gets no session flag)", "Session not found" in frame("E2") + screen)
finally:
    stub.terminate()

print(f"{sum(ok for _, ok in results)}/{len(results)} passed")
sys.exit(0 if all(ok for _, ok in results) else 1)
