"""Codex: which `-c key=value` overrides the app passes still load.

    python3 scripts/verify-cli/codex/config_keys.py <label> <bin> [key=value ...]
    → tmp/verify-cli/codex/<label>/config_keys/result.txt (one line per key)

0.175.0 deprecated `-c/--config` and made an unknown key exit with `unknown
configuration field …`; 0.174.0 ignored it. The app passes `-c` for the
daemon switch, the local-model provider, the catalog, the reasoning effort,
the API-key provider, the assistant's tools and the MCP lanes. Each key is
run through `codex features list` (it loads the config and prints, no model,
no network) in a scratch HOME; a key is `ok` when that exits 0, `rejected`
when the output names an unknown field, `error` for any other failure (a
provider or url without its companions fails on every version: compare the
two labels). Give `key=value` pairs to test others; the default list is what
`launch_prep.rs`, `local_drivers.rs`, `agent_api_keys.rs`, `assistant.rs` (its
`features.*` tool pin) and `root_mcp.rs` build today. A key that is `rejected` for the new binary and `ok`
for the old one is a launch that now exits. A key written `a=1 && b=2` passes several `-c`
at once: the API-key provider's keys only load together (alone each fails on
every version, "error"), so the default list ends with the whole set.
"""
import os
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402

KEYS = [
    "features.daemon_auto_start=false",
    'oss_provider="ollama"',
    'model_reasoning_effort="none"',
    'model_catalog_json="/nonexistent/model.json"',
    'web_search="live"',
    "features.shell_tool=false",
    "features.view_image=false",
    "features.goals=false",
    "features.apps=false",
    "features.plugins=false",
    "features.browser_use=false",
    "features.computer_use=false",
    "features.image_generation=false",
    "features.multi_agent=false",
    'approvals_reviewer="auto_review"',
    'tui.status_line=["model-name"]',
    'projects."/work".trust_level="trusted"',
    'mcp_servers.help.bearer_token_env_var="TOKEN"',
    'developer_instructions="x"',
    'mcp_servers.probe.url="http://127.0.0.1:9/mcp"',
    "mcp_servers={}",
    'model_provider="api_key"',
    'model_providers.api_key.name="OpenAI"',
    'model_providers.api_key.base_url="http://127.0.0.1:9/v1"',
    'model_providers.api_key.env_key="OPENAI_API_KEY"',
    'model_providers.api_key.wire_api="responses"',
    "model_providers.api_key.requires_openai_auth=false",
    "model_providers.api_key.supports_websockets=false",
    'model_provider="api_key" && model_providers.api_key.name="OpenAI"'
    ' && model_providers.api_key.base_url="http://127.0.0.1:9/v1"'
    ' && model_providers.api_key.env_key="OPENAI_API_KEY"'
    ' && model_providers.api_key.wire_api="responses"'
    " && model_providers.api_key.requires_openai_auth=false"
    " && model_providers.api_key.supports_websockets=false",
    "features.not_a_feature=false",
    "not_a_key=1",
]


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    label, binary = sys.argv[1], os.path.abspath(sys.argv[2])
    keys = sys.argv[3:] or KEYS
    out = common.out_dir("codex", label, "config_keys")
    home = os.path.join(out, "home")
    os.makedirs(os.path.join(home, ".codex"), exist_ok=True)
    env = common.clean_environ(common.scratch_env(home, {"CODEX_HOME": os.path.join(home, ".codex")}))
    lines = []
    for key in keys:
        args = [a for k in key.split(" && ") for a in ("-c", k)]
        p = subprocess.run([binary, *args, "features", "list"], env=env, cwd=home,
                           stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        text = (p.stdout + p.stderr).strip()
        if p.returncode == 0:
            verdict = "ok"
        elif "unknown configuration field" in text:
            verdict = "rejected"
        else:
            verdict = "error"
        first = next((ln for ln in text.splitlines() if ln.startswith("Error")), "")
        lines.append(f"{verdict:8} {key}  {first}")
    result = "\n".join(lines) + "\n"
    with open(os.path.join(out, "result.txt"), "w", encoding="utf-8") as f:
        f.write(result)
    print(result, end="")


if __name__ == "__main__":
    main()
