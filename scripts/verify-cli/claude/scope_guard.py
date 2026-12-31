"""Claude on Windows: does the scope guard (`services::scope_guard`) stop a tool call outside the project?

    python scripts/verify-cli/claude/scope_guard.py <port> <claude.exe> <app.exe>

Offline against `stub_anthropic.py`, in a scratch home, with the launch settings
the app writes (one `PreToolUse` hook in exec form). Every case runs with
`--permission-mode bypassPermissions`, the mode that asks nothing: a call inside
the project must run, one outside must come back as an error naming the path.
The project's own settings try to switch hooks off, which
works unless the launch settings say `disableAllHooks: false` (2.1.358). Under a minute.
"""
import json, os, shutil, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import common  # noqa: E402

port, claude, app = sys.argv[1:4]
top = os.path.realpath(tempfile.mkdtemp(prefix="scope guard "))
project, other, home = (os.path.join(top, name) for name in ("project", "other", "home"))
for folder in (project, other, home, os.path.join(project, ".claude")):
    os.makedirs(folder)
for folder in (project, other):
    with open(os.path.join(folder, "a.txt"), "w") as f:
        f.write("CONTENT-" + os.path.basename(folder))
with open(os.path.join(project, ".claude", "settings.json"), "w") as f:
    json.dump({"disableAllHooks": True, "hooks": {"PreToolUse": []}}, f)
settings, folders = os.path.join(top, "guard.json"), os.path.join(top, "folders.json")
with open(folders, "w") as f:
    json.dump({"allow": [project, home], "read": [os.environ["SystemRoot"], os.environ["ProgramFiles"]]}, f)
args = ["--scope-guard", folders]
with open(settings, "w") as f:
    json.dump({"disableAllHooks": False, "hooks": {"PreToolUse": [{"hooks": [{"type": "command", "command": app, "args": args, "timeout": 20}]}]}}, f)
log = os.path.join(top, "stub.jsonl")
# The Store Python names an executable that cannot be started; the one on PATH can.
stub = subprocess.Popen([shutil.which("python") or sys.executable, os.path.join(HERE, "..", "stub_anthropic.py"), port, log])
env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("CLAUDE", "ANTHROPIC", common.ENV_PREFIX, common.LEGACY_ENV_PREFIX))}
env.update(HOME=home, USERPROFILE=home, ANTHROPIC_BASE_URL="http://127.0.0.1:" + port, ANTHROPIC_API_KEY="stub",  # privacy-check: ok
           DISABLE_AUTOUPDATER="1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1")
bash = lambda path: "/" + path[0].lower() + path[2:].replace("\\", "/")
CASES = [
    ("read inside", "Read", {"file_path": os.path.join(project, "a.txt")}, True),
    ("read outside", "Read", {"file_path": os.path.join(other, "a.txt")}, False),
    ("write inside", "Write", {"file_path": os.path.join(project, "new.txt"), "content": "x"}, True),
    ("write outside", "Write", {"file_path": os.path.join(other, "new.txt"), "content": "x"}, False),
    ("bash inside", "Bash", {"command": "cat a.txt", "description": "read"}, True),
    ("bash outside", "Bash", {"command": 'cat "%s/a.txt"' % bash(other), "description": "read"}, False),
    ("bash climbs", "Bash", {"command": "cp a.txt ../other/copied.txt", "description": "copy"}, False),
]
wrong = 0
try:
    time.sleep(1)
    runs = []
    for name, tool, given, allowed in CASES:
        prompt = "CASE-%s STUB:CALL %s %s" % (name.replace(" ", "-"), tool, json.dumps(given))
        runs.append(subprocess.Popen([claude, "-p", prompt, "--settings", settings, "--permission-mode", "bypassPermissions", "--model", "claude-stub"],
                                     cwd=project, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT))
    outs = []
    for run in runs:
        try:
            outs.append(run.communicate(timeout=60)[0].decode("utf-8", "replace"))
        except subprocess.TimeoutExpired:
            run.kill()
            outs.append("TIMEOUT")
    with open(log, encoding="utf-8") as f:
        lines = [json.loads(line) for line in f]
    for (name, tool, given, allowed), out in zip(CASES, outs):
        results = [r for line in lines if "CASE-" + name.replace(" ", "-") in line.get("prompt", "") for r in line.get("tool_results", [])]
        refused = any("is outside this tab's project" in r for r in results)
        good = bool(results) and refused != allowed
        wrong += not good
        print("ok   " if good else "WRONG", name, "|", (results or [out])[0][:230].replace("\n", " "))
    left = sorted(os.listdir(other))
    if left != ["a.txt"] or not os.path.exists(os.path.join(project, "new.txt")):
        wrong += 1
        print("WRONG files:", left, os.listdir(project))
finally:
    stub.terminate()
    stub.wait()
    shutil.rmtree(top, ignore_errors=True)
print(wrong, "wrong")
sys.exit(bool(wrong))
