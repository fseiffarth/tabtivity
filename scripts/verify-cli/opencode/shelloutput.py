"""What a shell call's output looks like to the model and in the store (2.6.4 changes).

    python3 scripts/verify-cli/opencode/shelloutput.py <label> <bin> <port>

No tmux. One `opencode run` turn per case against the OpenAI stub in a tab-like
home: `env` (a pipe-backed shell gets TERM=dumb, NO_COLOR=1, pager and git
non-interactive defaults from 2.6.4) and a command printing 20000 lines (2.6.4
cuts long tool output from the middle with a marker naming the omitted range
and the file holding the whole). Per case it prints the output the stub got
back (head, marker line, tail, length) and the output stored in the session
database's tool part, which the app's transcript reader and the phone's shell
mask see. Diff two labels' output.
"""
import json
import os
import re
import sqlite3
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common, oc  # noqa: E402

label, binary, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
out = common.out_dir("opencode", label, "shelloutput")
home = os.path.join(out, "home")
work = os.path.join(home, "work")
os.makedirs(work, exist_ok=True)
log = os.path.join(out, "stub.jsonl")
open(log, "w").close()
stub = common.start_stub("stub_openai.py", port, log)
cases = {
    "env": {"command": "env | grep -E '^(TERM|NO_COLOR|COLORTERM|GIT_TERMINAL_PROMPT|GIT_EDITOR|PAGER|GIT_PAGER|DEBIAN_FRONTEND)=' | sort", "description": "env"},
    "long": {"command": "seq 1 20000", "description": "long"},
}
try:
    env, live = oc.home_env(home, oc.stub_config(port, permission={"*": "allow"}))
    env = common.clean_environ(env)
    for name, args in cases.items():
        n0 = len(oc.reqs(log))
        r = subprocess.run([binary, "run", f"STUB:CALL shell {json.dumps(args)}"], cwd=work, env=env,
                           capture_output=True, text=True, timeout=180, stdin=subprocess.DEVNULL)
        res = [x["tool_results"] for x in oc.reqs(log)[n0:] if x.get("tool_results")]
        text = res[-1][0] if res and res[-1] else ""
        lines = text.split("\n")
        print(label, name, "exit", r.returncode, "result chars", len(text), "lines", len(lines))
        print(label, name, "head", json.dumps(lines[:3])[:200])
        print(label, name, "tail", json.dumps(lines[-3:])[:200])
        for l in lines:
            if re.search(r"omitted|truncat|saved|full output", l, re.I):
                print(label, name, "marker", json.dumps(l)[:300])
                break
        if name == "env":
            print(label, name, "env lines", json.dumps(lines)[:400])
    db = os.path.join(home, ".local", "share", "opencode", "opencode.db")
    c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    for (data,) in c.execute("select data from session_part where type='tool' or data like '%\"tool\"%' order by rowid"):
        d = json.loads(data) if isinstance(data, str) else {}
        st = d.get("state") or d
        o = json.dumps(st)[:100000]
        print(label, "stored tool part", d.get("tool") or d.get("name"), "chars", len(o), "keys", sorted(st) if isinstance(st, dict) else type(st).__name__)
finally:
    stub.terminate()
