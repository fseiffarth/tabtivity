"""Mistral Vibe: the config a local-model tab gets (`local_drivers::vibe_local_config`), offline.

Usage: local_config.py <label> <vibe-bin> <port>

Writes the config the app writes for a local `vibe` tab (the model active, one
provider, the keys of `vibe_named_provider_block`/`vibe_named_model_block`;
keep them equal to `local_drivers.rs`) in two shapes, a tool model (no
`enabled_tools` line) and a model without tools (`enabled_tools =
["__no_tools__"]`), points the provider at `stub_openai.py` and sends one prompt
in each. Prints PASS/FAIL for: the TUI starts on the config (no config error),
the request names the model, and the tools the request offers (the stub logs
them): none with the allowlist, and for a tool model the list itself, printed so
a release's added tools (3.2.3: `web_fetch`, `compact_context`) show.

`VERIFY_VIBE_ARGS` (extra launch arguments, split on spaces) and `VERIFY_VIBE_ENV`
(`K=V;K=V` extra environment) try another way of switching the tools off.
"""
import json
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402

if len(sys.argv) != 4:
    sys.exit(__doc__)
label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
base = common.out_dir("vibe", label, "local_config")
shutil.rmtree(base, ignore_errors=True)
stub_log = os.path.join(base, "stub.jsonl")
os.makedirs(base, exist_ok=True)
stub = common.start_stub("stub_openai.py", port, stub_log)
results = []


def check(name, ok, detail=""):
    results.append(ok)
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  ({detail})" if detail else ""))


def config(tools):
    cfg = 'active_model = "qwen-local"\n'
    if not tools:
        cfg += 'enabled_tools = ["__no_tools__"]\n'
    cfg += (f'\n[[providers]]\nname = "ollama"\napi_base = "http://127.0.0.1:{port}/v1"\napi_key_env_var = ""\n'
            'api_style = "openai"\nbackend = "generic"\nreasoning_field_name = "reasoning_content"\n'
            'project_id = ""\nregion = ""\n\n[providers.extra_headers]\n')
    cfg += ('\n[[models]]\nname = "qwen3:8b"\nprovider = "ollama"\nalias = "qwen-local"\ntemperature = 0.2\n'
            'input_price = 0.0\noutput_price = 0.0\nthinking = "off"\nauto_compact_threshold = 200000\n')
    return cfg


def requests():
    try:
        return [json.loads(line) for line in open(stub_log) if line.startswith("{\"path\"")]
    except OSError:
        return []


try:
    for case, tools in (("tools", True), ("notools", False)):
        home = common.out_dir("vibe", label, "local_config", case, "home")
        vibe, work = os.path.join(home, ".vibe"), os.path.join(home, "work")
        os.makedirs(vibe, exist_ok=True)
        os.makedirs(work, exist_ok=True)
        with open(os.path.join(vibe, "config.toml"), "w") as f:
            f.write(config(tools))
        extra_env = dict(kv.split("=", 1) for kv in os.environ.get("VERIFY_VIBE_ENV", "").split(";") if "=" in kv)
        env = common.scratch_env(home, {"VIBE_HOME": vibe, "VIBE_ENABLE_UPDATE_CHECKS": "false",
                                        "PATH": os.environ.get("PATH", "/usr/bin:/bin"), **extra_env})
        argv = [binp, *os.environ.get("VERIFY_VIBE_ARGS", "").split()]
        t = common.Tui(common.out_dir("vibe", label, "local_config", case), argv, work, env, size=(110, 36), keep=30)
        try:
            for _ in range(60):
                s = t.plain()
                if "trust" in s.lower() and ("folder" in s.lower() or "directory" in s.lower()):
                    t.keys("Enter")
                time.sleep(0.5)
                if ">" in s and "─" in s and "Initializing…" not in s:
                    break
            time.sleep(2)
            n = len(requests())
            t.type("say hi")
            t.keys("Enter")
            t.wait("stub answer done", 40)
            time.sleep(1)
            screen = t.plain()
            t.cap("end")
        finally:
            t.close()
        got = requests()[n:]
        tools_offered = got[0].get("tools", []) if got else None
        check(f"{case}: the request names the config's model", bool(got) and got[0].get("model") == "qwen3:8b",
              f"{got[0].get('model') if got else None}")
        if tools:
            check(f"{case}: Vibe's own tools are offered", bool(tools_offered), f"{tools_offered}")
        else:
            check(f"{case}: no tool is offered", tools_offered == [], f"{tools_offered}")
        check(f"{case}: no config error on screen", "onfig" not in screen.split("say hi")[0] or "error" not in screen.lower())
finally:
    stub.terminate()

print(f"{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
