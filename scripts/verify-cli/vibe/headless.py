"""Mistral Vibe: a tmux-free headless check (for a host with no tmux, e.g. Windows), offline.

Usage: headless.py <label> <vibe-bin> <port>

Runs `vibe -p` against `stub_openai.py` in a scratch `VIBE_HOME` and prints
PASS/FAIL for what a one-shot run shows without a TUI: the config the app writes
for a local-model tab parses (tools on, and `enabled_tools = ["__no_tools__"]`; `VERIFY_VIBE_NOTOOLS` (`;` = newline) and
`VERIFY_VIBE_ARGS` try another way of switching the tools off), the request names the model and offers the tools (printed, so a release's added
tools show), `VIBE_ACTIVE_MODEL` picks the model, the user-level `.vibe/AGENTS.md`
reaches the model, and a `hooks.toml` dump hook of every type the binary names
fires with its `VIBE*` environment (types and keys printed for a `diff`).
It does not cover the TUI screens, `--resume`/`--session-id` against a live
window or the session hook script (a POSIX `sh`): use resume.py and
turn_hooks.py on Linux/macOS for those.
"""
import json
import os
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402

if len(sys.argv) != 4:
    sys.exit(__doc__)
label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
base = common.out_dir("vibe", label, "headless")
shutil.rmtree(base, ignore_errors=True)
os.makedirs(base, exist_ok=True)
stub_log = os.path.join(base, "stub.jsonl")
stub = common.start_stub("stub_openai.py", port, stub_log)
results = []


def check(name, ok, detail=""):
    results.append(ok)
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  ({detail})" if detail else ""))


def requests():
    try:
        return [json.loads(line) for line in open(stub_log) if line.startswith('{"path"')]
    except OSError:
        return []


def cfg(tools, active="qwen-local"):
    c = f'active_model = "{active}"\n'
    if not tools:
        c += os.environ.get("VERIFY_VIBE_NOTOOLS", 'enabled_tools = ["__no_tools__"]').replace(";", "\n") + "\n"
    c += (f'\n[[providers]]\nname = "ollama"\napi_base = "http://127.0.0.1:{port}/v1"\napi_key_env_var = ""\n'
          'api_style = "openai"\nbackend = "generic"\nreasoning_field_name = "reasoning_content"\n'
          'project_id = ""\nregion = ""\n\n[providers.extra_headers]\n')
    for name, alias in (("qwen3:8b", "qwen-local"), ("other:1b", "other-local")):
        c += (f'\n[[models]]\nname = "{name}"\nprovider = "ollama"\nalias = "{alias}"\ntemperature = 0.2\n'
              'input_price = 0.0\noutput_price = 0.0\nthinking = "off"\nauto_compact_threshold = 200000\n')
    return c


def win_env():
    """Windows needs SYSTEMROOT (winsock) and TEMP for Python children; nothing else of the user's."""
    if os.name != "nt":
        return {}
    return {k: os.environ[k] for k in ("SYSTEMROOT", "SystemDrive", "windir", "TEMP", "TMP", "COMSPEC", "PATHEXT") if k in os.environ}


def run(case, tools, extra_env=None, hooks=False, args=(), prompt="say hi"):
    home = common.out_dir("vibe", label, "headless", case, "home")
    vibe, work = os.path.join(home, ".vibe"), os.path.join(home, "work")
    os.makedirs(vibe, exist_ok=True)
    os.makedirs(work, exist_ok=True)
    with open(os.path.join(vibe, "config.toml"), "w") as f:
        f.write(cfg(tools))
    with open(os.path.join(vibe, "AGENTS.md"), "w") as f:
        f.write("When asked anything, include STUBMARK-USERAGENTS in your thinking.\n")
    dump = os.path.join(home, "dump")
    os.makedirs(dump, exist_ok=True)
    if hooks:
        hook = os.path.join(home, "dump.py")
        with open(hook, "w") as f:
            f.write("import json,os,sys\nd=sys.argv[1]\nraw=sys.stdin.read()\n"
                    "try: p=json.loads(raw)\nexcept Exception: p={}\n"
                    "n=len(os.listdir(d))\nt=p.get('hook_event_name') or p.get('type') or 'x'\n"
                    "json.dump({'payload_keys':sorted(p),'env':sorted(k for k in os.environ if k.startswith('VIBE')),"
                    "'type':t},open(os.path.join(d,'%02d-%s.json'%(n,t)),'w'))\n")
        q = lambda s: s.replace("\\", "/")
        types = ["session_start", "pre_agent", "post_agent", "pre_tool", "post_tool", "notification", "session_end",
                 "pre_llm", "post_llm"]
        with open(os.path.join(vibe, "hooks.toml"), "w") as f:
            for t in types:
                f.write(f'[[hooks]]\nname = "dump-{t}"\ntype = "{t}"\n'
                        f'command = "\\"{q(sys.executable)}\\" \\"{q(hook)}\\" \\"{q(dump)}\\""\ntimeout = 10.0\n\n')
    env = common.scratch_env(home, {"VIBE_HOME": vibe, "VIBE_ENABLE_UPDATE_CHECKS": "false",
                                    "PATH": os.environ.get("PATH", ""), **win_env(), **(extra_env or {})})
    n = len(requests())
    r = subprocess.run([binp, *args, "-p", prompt], cwd=work, env=env, capture_output=True, text=True, timeout=120,
                       stdin=subprocess.DEVNULL)
    return r, requests()[n:], dump


try:
    r, got, _ = run("tools", True)
    check("tools: exit 0 and a request reached the stub", r.returncode == 0 and bool(got), f"rc={r.returncode} {r.stderr[-200:]!r}")
    check("tools: the request names the config's model", bool(got) and got[0].get("model") == "qwen3:8b")
    tl = got[0].get("tools", []) if got else []
    check("tools: Vibe's own tools offered", bool(tl), f"{sorted(tl)}")
    mark = got and "STUBMARK-USERAGENTS" in json.dumps(got[0])
    check("tools: user-level .vibe/AGENTS.md reaches the model", bool(mark), f"keys={sorted(got[0]) if got else None}")
    r, got, _ = run("notools", False, args=os.environ.get("VERIFY_VIBE_ARGS", "").split())
    check("notools: no tool offered", bool(got) and got[0].get("tools", None) == [], f"{got[0].get('tools') if got else None}")
    r, got, _ = run("active", True, {"VIBE_ACTIVE_MODEL": "other-local"})
    check("VIBE_ACTIVE_MODEL picks the model", bool(got) and got[0].get("model") == "other:1b", f"{got[0].get('model') if got else None}")
    r, got, dump = run("hooks", True, hooks=True)
    fired = sorted(os.listdir(dump))
    print("hooks fired:", fired)
    for f in fired:
        print("  ", f, json.load(open(os.path.join(dump, f))))
    check("hooks: session_start/pre_agent/post_agent/session_end fire in -p", all(
        any(t in f for f in fired) for t in ("session_start", "pre_agent", "post_agent", "session_end")))
    # --session-id / --resume <id> (3.2.3+), headless: the store's CURRENT, the resumed history, the refusal.
    sid = "0a1b2c3d-1111-4222-8333-444455556666"
    r, got, _ = run("sid", True, args=("--session-id", sid), prompt="alpha one")
    cur = os.path.join(base, "sid", "home", ".vibe", "logs", "session", "unified", sid, "CURRENT")
    check("--session-id: the store holds unified/<id>/CURRENT", os.path.isfile(cur), f"rc={r.returncode}")
    r, got, _ = run("sid", True, args=("--resume", sid), prompt="alpha two")
    check("--resume <id>: the request carries the first prompt too",
          bool(got) and "alpha one" in json.dumps(got[-1].get("user_text")) , f"rc={r.returncode}")
    r, got, _ = run("sid", True, args=("--session-id", sid), prompt="alpha three")
    check("--session-id of a saved session is refused", r.returncode != 0 and "already exists" in (r.stdout + r.stderr), f"rc={r.returncode}")
finally:
    stub.terminate()

print(f"{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
