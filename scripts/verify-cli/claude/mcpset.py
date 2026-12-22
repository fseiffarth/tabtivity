"""Claude: which MCP servers, tools and slash commands a pinned launch loads, offline against a stub.

    python3 scripts/verify-cli/claude/mcpset.py <label> <claude-bin> <port> [case ...]
    -> tmp/verify-cli/claude/<label>/mcpset/<case>/{init.json,stub.jsonl}

No login, no paid turn: a scratch HOME with an `apiKeyHelper`, a user-level stdio MCP server
(`elic`, in `.claude.json`) and `stub_anthropic.py` on `<port>`. One `-p` turn per case in
stream-json; the `system/init` message lists what loaded (`mcp_servers`, `tools`,
`slash_commands`, `plugins`), and the stub's log lists the tools the request offered. Cases:

  plain       no pinning: the user's `elic` server loads (the baseline)
  assistant   the Tabby assistant's Claude launch (`services::agent::assistant::launch_line`):
              `--tools WebSearch --strict-mcp-config --mcp-config <lane> --disable-slash-commands`
  bare        the same without `--mcp-config` (no lane granted)
  local       the local-model form: `--tools "" --strict-mcp-config --mcp-config <lane>`

2.1.353 words `--strict-mcp-config` as "only use built-in MCP servers and those from
`--mcp-config`" (2.1.352: "only MCP servers from `--mcp-config`"). The assistant's tool set is
pinned by this flag plus `--tools`, so a built-in server that loads under it would be a tool the
pinning did not name: this prints every server and mcp tool that loaded. A built-in that needs a
claude.ai login (the Claude Platform plugin) cannot show here; run the probe with a subscription
login's HOME to see it.
"""
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common  # noqa: E402
import turn_hooks  # noqa: E402

LANE = {"mcpServers": {"web": {"type": "http", "url": "http://127.0.0.1:9/mcp/web",
                               "headers": {"Authorization": "Bearer ${PROBE_TOKEN}"}}}}
CASES = {
    "plain": [],
    "assistant": ["--tools", "WebSearch", "--strict-mcp-config", "--mcp-config", json.dumps(LANE),
                  "--disable-slash-commands"],
    "bare": ["--tools", "WebSearch", "--strict-mcp-config", "--disable-slash-commands"],
    "local": ["--tools", "", "--strict-mcp-config", "--mcp-config", json.dumps(LANE),
              "--disable-slash-commands"],
}


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    base = common.out_dir("claude", label, "mcpset")
    stub = common.start_stub("stub_anthropic.py", port, os.path.join(base, "stub.jsonl"))
    try:
        for case in sys.argv[4:] or CASES:
            out, _home, work, _dump, env = turn_hooks.setup(base, case, port, [])
            env["PROBE_TOKEN"] = "probe"
            e = common.clean_environ(env)
            for k in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE"):
                e.pop(k, None)
            r = subprocess.run([binp, "-p", "hi", "--output-format", "stream-json", "--verbose", *CASES[case]],
                               cwd=work, env=e, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120)
            init = {}
            for line in r.stdout.splitlines():
                try:
                    m = json.loads(line)
                except ValueError:
                    continue
                if m.get("type") == "system" and m.get("subtype") == "init":
                    init = m
                    break
            keep = {k: init.get(k) for k in ("tools", "mcp_servers", "slash_commands", "plugins", "skills", "agents")}
            common.write_json(os.path.join(out, "init.json"), keep)
            mcp_tools = [t for t in (init.get("tools") or []) if str(t).startswith("mcp__")]
            print(f"{case}: exit {r.returncode}; mcp_servers={json.dumps(init.get('mcp_servers'))}; "
                  f"tools={init.get('tools')}; mcp tools={mcp_tools}; "
                  f"slash={len(init.get('slash_commands') or [])} plugins={json.dumps(init.get('plugins'))}")
    finally:
        stub.terminate()


if __name__ == "__main__":
    main()
