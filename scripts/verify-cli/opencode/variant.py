"""The model variants OpenCode offers, and how the composer names the picked one.

    python3 scripts/verify-cli/opencode/variant.py <label> <bin> <port> [model ...]
    → tmp/verify-cli/opencode/<label>/variant/{<model>_list,<model>_picked,<model>_after,<model>_mini}@<cols>x40.esc, stub.jsonl

The `openai` provider's baseURL points at the stub (`/v1/responses`), so no key
or paid turn is needed. Per model: the full TUI's `Select variant` list, its
last row picked (2.6.7 adds `persistent` to more Responses models), the
composer row after it and after one turn, then `mini` on the same home. The
frames go into the parser replay. Run it from a tab that is not OpenCode.
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oc  # noqa: E402
from oc import common  # noqa: E402

label, binp, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
models = sys.argv[4:] or ["gpt-6.3-astra", "gpt-6.1-sol"]
out = common.out_dir("opencode", label, "variant")
log = os.path.join(out, "stub.jsonl")
if os.path.exists(log):
    os.remove(log)
stub = common.start_stub("stub_openai.py", port, log)


def rows(t, *words):
    return [line.strip() for line in t.plain().split("\n") if any(w in line for w in words)]


try:
    for model in models:
        home = common.out_dir("opencode", label, f"h-variant-{model}")
        work = common.out_dir("opencode", label, f"h-variant-{model}", "work")
        cfg = {"model": f"openai/{model}", "permission": {"*": "allow"},
               "provider": {"openai": {"options": {"apiKey": "sk-stub", "baseURL": f"http://127.0.0.1:{port}/v1"}}}}
        env, _live = oc.home_env(home, cfg)
        t = common.Tui(out, [binp, "--standalone"], work, env)
        try:
            print(label, model, "ready", t.wait("commands", 60))
            time.sleep(3)
            t.type("/variants")
            t.keys("Enter", pause=2.0)
            t.cap(f"{model}_list")
            listed = t.plain()
            print(label, model, "list", json.dumps([l.strip() for l in listed.split("\n") if l.strip(" \u2588\u2580\u2584")][:40]))
            options = [l.strip(" \u2503\u25aa") for l in listed.split("Select variant")[-1].split("\n")[1:]]
            options = options[: options.index("")] if "" in options else options
            if "persistent" in options:
                current = next((i for i, l in enumerate(listed.split("Select variant")[-1].split("\n")[1:]) if "\u25aa" in l), 0)
                for _ in range(options.index("persistent") - current):
                    t.keys("Down", pause=0.4)
            else:
                t.keys("Up", pause=0.8)
            t.keys("Enter", pause=2.0)
            t.cap(f"{model}_picked")
            print(label, model, "picked", json.dumps(rows(t, "Build ·")))
            t.type("Say hi.")
            t.keys("Enter")
            print(label, model, "answered", t.wait("stub answer done", 30))
            time.sleep(4)
            t.cap(f"{model}_after")
            print(label, model, "after", json.dumps(rows(t, "Build ·")))
        finally:
            t.close()
        t = common.Tui(out, [binp, "mini", "--model", f"openai/{model}", "--standalone"], work, env)
        try:
            print(label, model, "mini ready", t.wait("ctrl+p", 60))
            time.sleep(3)
            t.cap(f"{model}_mini")
            print(label, model, "mini", json.dumps(rows(t, "ctrl+p")))
        finally:
            t.close()
finally:
    stub.terminate()
