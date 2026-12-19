"""How OpenCode 2.6's cache-hit rate and subagent spend read in the footers.

    python3 scripts/verify-cli/opencode/cache.py <label> <bin> <port> full|mini [cached]
    → tmp/verify-cli/opencode/<label>/cache-<mode>/{after_turn,after_sub}@120x40.esc, narrow_<cols>@<cols>x40.esc, stub.jsonl

2.6.0 added live prompt-cache hit rates and direct-child subagent spend to the
sidebar, footers, `Subagents` tab and tool rows. The stub reports `cached`
(default 80) of its 100 prompt tokens as cached (`STUB_CACHED`), the model entry
carries a price so a spend can show, and two turns are run: a plain answer and
a subagent. The frames go into the replay (`parsers/frames.probe.ts`), whose
Reader, mini-status and picker readers must read them as without a hit rate.
Run it from a tab that is not OpenCode (see chat_send.py).
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oc  # noqa: E402
from oc import common  # noqa: E402

label, binp, port, mode = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
cached = sys.argv[5] if len(sys.argv) > 5 else "80"
out = common.out_dir("opencode", label, f"cache-{mode}")
home = common.out_dir("opencode", label, f"h-cache-{mode}")
work = common.out_dir("opencode", label, f"h-cache-{mode}", "work")
cfg = oc.stub_config(port, permission={"*": "allow"})
cfg["provider"]["ollama"]["models"]["stub"]["cost"] = {"input": 3, "output": 15, "cache_read": 0.3}
cfg["provider"]["ollama"]["models"]["stub"]["limit"] = {"context": 200000, "output": 8000}
env, _live = oc.home_env(home, cfg)
os.environ["STUB_CACHED"] = cached
log = os.path.join(out, "stub.jsonl")
if os.path.exists(log):
    os.remove(log)
stub = common.start_stub("stub_openai.py", port, log)
args = ["--standalone"] if mode == "full" else ["mini", "--model", "ollama/stub", "--standalone"]
t = common.Tui(out, [binp, *args], work, env)
try:
    print(label, mode, "ready", t.wait("stub", 40))
    time.sleep(3)
    for name, prompt in (("turn", "Say CACHEMARK."),
                         ("sub", 'STUB:CALL subagent ' + json.dumps({"description": "child", "prompt": "say hi", "agent": "general"}))):
        t.type(prompt)
        for _ in range(5):
            t.keys("Enter")
            if t.wait("stub answer done", 6):
                break
        time.sleep(6)
        t.cap(f"after_{name}")
        plain = t.plain()
        rows = [l.strip() for l in plain.split("\n") if "Build ·" in l or "ctrl+p" in l or "cache" in l.lower() or "%" in l]
        print(label, mode, name, json.dumps(rows[-6:]))
    # The status row narrows by dropping groups; the cache group must never push
    # the context out (mobile-web openCodeMini.ts reads it from the groups before it).
    for cols in (80, 60, 40):
        t.size(cols, 40)
        time.sleep(1)
        t.cap(f"narrow_{cols}")
        rows = [l.strip() for l in t.plain().split("\n") if "ctrl+p" in l or "cache" in l or "(0%)" in l]
        print(label, mode, cols, json.dumps(rows[-2:]))
finally:
    t.close()
    stub.terminate()
