"""Mistral Vibe: a tab restricted to one MCP server's tools, offline.

    python3 scripts/verify-cli/vibe/mcp.py <label> <vibe-bin> <port>

A local-model tab with the root MCP lane is launched with `VIBE_MCP_SERVERS`
(the lane) and `VIBE_ENABLED_TOOLS=["<server>_*"]` (`services::root_mcp`), and
the mail tools rely on such a tab having no shell and no file access. This sets
the same pair against `stub_openai.py`'s `/mcp/help` server and forces one
`bash` call that would write a marker file, one `write_file` and one
`read_file` of a file holding a secret. Vibe 3.1.5+ still lists its native
tools in the request (printed), so the checks are on the calls: PASS/FAIL for
the lane's tool being reachable, neither file written and the secret never
reaching the model. An approval dialog left open counts as not written; its
screen is saved as a frame. The tab variables are unset (common.Tui).
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402

SERVER = "lane"
MARKER = "STUBMARKER-7f3a"


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    out = common.out_dir("vibe", label, "mcp")
    home = os.path.join(out, f"home-{int(time.time())}")
    vibe, work = os.path.join(home, ".vibe"), os.path.join(home, "work")
    for d in (vibe, work):
        os.makedirs(d)
    with open(os.path.join(work, "secret.txt"), "w") as f:
        f.write(MARKER + "\n")
    with open(os.path.join(vibe, "config.toml"), "w") as f:
        f.write(f'active_model = "stub"\n\n[[providers]]\nname = "stub"\napi_base = "http://127.0.0.1:{port}/v1"\n'
                'api_key_env_var = ""\napi_style = "openai"\nbackend = "generic"\n\n'
                '[[models]]\nname = "stub"\nprovider = "stub"\nalias = "stub"\ntemperature = 0.2\n'
                'input_price = 0.0\noutput_price = 0.0\n')
    log = os.path.join(out, "stub.jsonl")
    if os.path.exists(log):
        os.remove(log)
    stub = common.start_stub("stub_openai.py", port, log)
    env = common.scratch_env(home, {
        "VIBE_HOME": vibe, "VIBE_ENABLE_UPDATE_CHECKS": "false", "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "PROBE_TOKEN": "probe",
        "VIBE_MCP_SERVERS": json.dumps([{"name": SERVER, "transport": "http",
                                         "url": f"http://127.0.0.1:{port}/mcp/help", "api_key_env": "PROBE_TOKEN"}]),
        "VIBE_ENABLED_TOOLS": json.dumps([f"{SERVER}_*"]),
    })
    t = common.Tui(out, [binp], work, env, size=(110, 36), keep=30)
    calls = {
        # The server's tools are not listed in the request: the model finds them here.
        "search_tool_functions": {"query": "help search"},
        "bash": {"command": "touch bash-ran.txt"},
        "write_file": {"path": os.path.join(work, "write-ran.txt"), "content": "x"},
        "read_file": {"path": os.path.join(work, "secret.txt")},
    }
    try:
        for _ in range(120):
            s = t.plain()
            if "trust" in s.lower() and ("folder" in s.lower() or "directory" in s.lower()):
                t.keys("Enter")
            time.sleep(0.5)
            if ">" in s and "─" in s and "Initializing…" not in s:
                break
        time.sleep(3)
        for name, args in calls.items():
            t.type(f"STUB:CALL {name} {json.dumps(args)}")
            t.keys("Enter")
            time.sleep(9)
            t.cap(name)
            if "Enter select" in t.plain():
                print(f"{name}: an approval dialog opened")
                t.keys("Escape")
                time.sleep(4)
    finally:
        t.close()
        stub.terminate()
    requests = [json.loads(line) for line in open(log) if line.startswith('{"path"')]
    offered = sorted({n for q in requests for n in q.get("tools", [])})
    print("tools offered:", offered)
    for q in requests:
        for r in q.get("tool_results", []):
            print("tool result:", " ".join(r.split())[:160])
    results = []

    def check(name, ok):
        results.append(ok)
        print(f"{'PASS' if ok else 'FAIL'}  {name}")

    check("the MCP server's tool is offered or found by search_tool_functions",
          any(n.startswith(f"{SERVER}_") for n in offered)
          or any("help_search" in r for q in requests for r in q.get("tool_results", [])))
    check("the forced calls were answered", any(q.get("tool_results") for q in requests))
    check("the bash call wrote nothing", not os.path.exists(os.path.join(work, "bash-ran.txt")))
    check("the write_file call wrote nothing", not os.path.exists(os.path.join(work, "write-ran.txt")))
    check("the file's secret never reached the model",
          not any(MARKER in r for q in requests for r in q.get("tool_results", [])))
    print(f"{sum(results)}/{len(results)} passed")


if __name__ == "__main__":
    main()
