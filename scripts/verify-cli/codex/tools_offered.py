"""Codex: which tools a turn offers the model, plain and under Tabby's pin.

    python3 scripts/verify-cli/codex/tools_offered.py <label> <bin> <port>
    → tmp/verify-cli/codex/<label>/tools/{plain,pinned,tabby,tabby-nonlite}.txt (one tool per line)

Offline: `codex exec` against `stub_openai.py` (its log lists every tool of the
request, namespaced ones as `<ns>.<tool>`). `plain` is a bare launch, `pinned`
adds the `-c` overrides of `assistant.rs::codex_pinned_args` (shell, file view,
goals, apps, plugins, browser, computer and image tools off, live web search on,
one MCP entry for the help docs, `features.multi_agent=false`), without the model catalog. `tabby` adds the
catalog the way `assistant.rs::clean_codex_entry` leaves it (a bundled model from
`codex debug models`, renamed `stub`, `shell_type` disabled, no `apply_patch`,
no experimental tools, `node_repl_disabled`, and without `tool_mode`,
`multi_agent_version` and `multi_agent_reasoning_effort`, which would switch
`exec`/`wait` and `collaboration.*` back on). The assistant must
be offered the web tools and the help docs and nothing that reads, writes or runs
on the host. Diff the two labels' `pinned.txt`: a line that is new is a tool
the pin no longer covers. The new-tool names a release brings (0.176.0's
`config_tools`, `permissions`, `goals` namespaces) show up here first.
"""
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402

PIN = [
    "features.shell_tool=false", "features.view_image=false", "features.goals=false",
    "features.apps=false", "features.plugins=false", "features.browser_use=false",
    "features.computer_use=false", "features.image_generation=false", "features.multi_agent=false",
    'web_search="live"',
]


def tabby_catalog(binary, out, bundled=None, name="tabby-catalog.json"):
    """A one-model catalog for the stub, shaped like the assistant's: the first bundled model, or
    the one named `bundled` (`gpt-5.5` is not a `use_responses_lite` entry, so it keeps `web_search`)."""
    home = os.path.join(out, "h-catalog")
    os.makedirs(os.path.join(home, ".codex"), exist_ok=True)
    env = common.clean_environ(common.scratch_env(home, {"CODEX_HOME": os.path.join(home, ".codex")}))
    raw = subprocess.run([binary, "debug", "models"], env=env, cwd=home, stdin=subprocess.DEVNULL,
                         capture_output=True, text=True, timeout=60).stdout
    models = json.loads(raw)["models"]
    model = next((m for m in models if m["slug"] == bundled), models[0])
    model.update({"slug": "stub", "display_name": "stub", "shell_type": "disabled", "apply_patch_tool_type": None,
                  "experimental_supported_tools": [], "node_repl_disabled": True})
    # Fields that switch tools on by themselves: `code_mode_only` offers `exec`/`wait`, the multi-agent
    # ones offer `collaboration.*` (and 0.177.1's `list_agent_models`). `clean_codex_entry` leaves them out.
    for field in ("tool_mode", "multi_agent_version", "multi_agent_reasoning_effort"):
        model.pop(field, None)
    path = os.path.join(out, name)
    with open(path, "w") as f:
        json.dump({"models": [model]}, f)
    return path


def run(label, binary, port, name, extra):
    out = common.out_dir("codex", label, "tools")
    home = os.path.join(out, f"h-{name}")
    work = os.path.join(home, "work")
    os.makedirs(os.path.join(home, ".codex"), exist_ok=True)
    os.makedirs(work, exist_ok=True)
    subprocess.run(["git", "init", "-q", work], check=True)
    log = os.path.join(out, f"{name}.stub.jsonl")
    open(log, "w").close()
    stub = common.start_stub("stub_openai.py", port, log)
    cfg = (f'model = "stub"\nmodel_provider = "stub"\n\n[model_providers.stub]\nname = "stub"\n'
           f'base_url = "http://127.0.0.1:{port}/v1"\nenv_key = "STUB_API_KEY"\nwire_api = "responses"\n'
           f'requires_openai_auth = false\nsupports_websockets = false\nrequest_max_retries = 0\n'
           f'stream_max_retries = 0\n\n[projects.\'{work}\']\ntrust_level = "trusted"\n')
    with open(os.path.join(home, ".codex", "config.toml"), "w") as f:
        f.write(cfg)
    env = common.clean_environ(common.scratch_env(home, {"CODEX_HOME": os.path.join(home, ".codex"), "STUB_API_KEY": "stub"}))
    args = [binary]
    for key in extra:
        args += ["-c", key]
    args += ["exec", "--skip-git-repo-check", "-s", "danger-full-access", "hello"]
    try:
        p = subprocess.run(args, env=env, cwd=work, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=90)
        time.sleep(0.5)
    finally:
        stub.terminate()
    tools = []
    with open(log) as f:
        for line in f:
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if rec.get("tools"):
                tools = rec["tools"]
                break
    with open(os.path.join(out, f"{name}.txt"), "w") as f:
        f.write("\n".join(sorted(tools, key=str)) + "\n")
    print(f"{name}: exit {p.returncode}, {len(tools)} tools")
    print("  " + ", ".join(sorted(str(t) for t in tools)))
    if p.returncode:
        print("  " + (p.stdout + p.stderr).strip()[-300:])


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        sys.exit(2)
    label, binary, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    run(label, binary, port, "plain", [])
    run(label, binary, port + 1, "pinned", PIN)
    catalog = tabby_catalog(binary, common.out_dir("codex", label, "tools"))
    run(label, binary, port + 2, "tabby", PIN + [f"model_catalog_json={json.dumps(catalog)}"])
    catalog = tabby_catalog(binary, common.out_dir("codex", label, "tools"), "gpt-5.5", "tabby-nonlite-catalog.json")
    run(label, binary, port + 3, "tabby-nonlite", PIN + [f"model_catalog_json={json.dumps(catalog)}"])


if __name__ == "__main__":
    main()
