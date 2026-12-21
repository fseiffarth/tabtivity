"""OpenCode without a terminal multiplexer (Windows): one `opencode run` turn per case.

    python3 scripts/verify-cli/opencode/headless.py <label> <bin> <port>

For hosts with no tmux (the pty probes cannot run there). Starts the OpenAI stub,
runs `run` with a prompt (STUB:CALL write, then plain) in a scratch
home with the app's session plugin listed, then prints the `opencode.db` tables
and column lists the app's readers use (session_v2, session_message, session_part,
blob_v2, blob_ref_v2, session_asset, job), row counts, the stored tool names
and the plugin's `<uid>.turn` word. Compare two labels' outputs with `diff`.
Covers the store schema only, not the TUI screens.
"""
import json, os, sqlite3, subprocess, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common, oc  # noqa: E402

label, binary, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
out = os.path.join(common.OUT, "opencode", f"headless-{label}")
home = os.path.join(out, "home"); work = os.path.join(home, "work")
os.makedirs(work, exist_ok=True)  # also creates `out`
log = os.path.join(out, "stub.jsonl")
stub = common.start_stub("stub_openai.py", port, log)
try:
    env, live = oc.home_env(home, oc.stub_config(port))
    env = common.clean_environ(env)
    for prompt in ('STUB:CALL write {"path":"a.txt","content":"x"}', "plain hello"):
        r = subprocess.run([binary, "run", prompt], cwd=work, env=env, capture_output=True, text=True, timeout=180, stdin=subprocess.DEVNULL)
        print("exit", r.returncode, "|", (r.stdout or "").strip()[-200:].replace("\n", " / "), "|", (r.stderr or "").strip()[-200:].replace("\n", " / "))
    db = os.path.join(home, ".local", "share", "opencode", "opencode.db")
    c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    for (t,) in c.execute("select name from sqlite_master where type='table' and name glob '[sbj]*' order by 1"):
        if t.startswith(("session", "blob", "job")):
            cols = [r[1] for r in c.execute(f"pragma table_info({t})")]
            print(t, c.execute(f"select count(*) from {t}").fetchone()[0], cols)
    print("part types", sorted(c.execute("select type, count(*) from session_part group by 1")))
    print("message types", sorted(c.execute("select type, count(*) from session_message group by 1")))
    for root, _, files in os.walk(live):
        for f in files: print("live", f, open(os.path.join(root, f), errors="replace").read()[:80].replace("\n", " "))
    print("offered", sorted({t for l in oc.reqs(log) for t in (l.get("tools") or [])}))
finally:
    stub.terminate()
