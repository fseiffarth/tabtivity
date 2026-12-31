"""Antigravity's custom `statusLine` command (1.5.29+) beside the app's hook, offline.

    python3 scripts/verify-cli/antigravity/statusline.py approval <label> <bin> <port>
    python3 scripts/verify-cli/antigravity/statusline.py rate     <label> <bin> <port>
    python3 scripts/verify-cli/antigravity/statusline.py compat   <label> <bin> <port>
    python3 scripts/verify-cli/antigravity/statusline.py command  <label> <bin> <port>
    → tmp/verify-cli/antigravity/<label>/statusline-<mode>/ (frames, timeline.log, payloads/)

A probe script registered as `"statusLine": {"type": "command", "command": …,
"stack_with_default": true}` in the scratch home's
`.gemini/antigravity-cli/settings.json` appends every run's stdin to
`timeline.log` with a nanosecond stamp, beside the app's hook (rebuilt from
hook.sh as hooks.py does) and a dumping user hook that stamps the same file, so
the order of the two kinds of event reads off one list. It prints nothing.
The tab variables get made-up values (hooks.py's `TabAgy`).

`approval`: permission prompts on. A plain turn, then a `run_command` waiting on
its approval answered yes (Enter), another refused (Esc at the prompt), and a
third whose turn is cancelled while it waits and another cancelled while the
model streams (Esc). Prints, per step, the status line's runs collapsed to
changes of (agent_state, tool_confirmation_pending, conversation_id) beside the
hook events, in order, with the milliseconds since the step began.

`rate`: a turn held 12 s after a tool call (`STUB:HOLD`, the spinner redraws), an idle
stretch and 40 typed keys: the status line's runs per second in each, the most in
any one second, and the keys the payload carries.

`compat`: the payload's shape in every state it was seen in, with the settings
file carrying extra keys on `statusLine` (`padding`, an unknown one), no `type`,
a non-string `command`, and a command that does not exist or exits 1 noisily:
whether the CLI still starts, runs a turn and draws its footer. Run it on the
oldest baseline (an agy that predates the key) too: the setting must be ignored.

`command`: how the `command` string is run, with the script in a folder whose
name holds a space and a quote: bare, wrapped in single quotes (POSIX-quoted),
and followed by an argument. Counts the runs and prints the argument the script
saw, so a direct exec and a shell can be told apart.
"""
import json
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from agy import common  # noqa: E402
import hooks  # noqa: E402
from hooks import TabAgy, UIDS, WINDOWS, prepare, ps_quote  # noqa: E402

SL_SH = """#!/bin/sh
# The probe's status-line command: one stamped line per run, nothing printed.
p=$(cat | tr '\\n\\r' '  ')
printf '%s sl %s\\n' "$(date +%s%N)" "$p" >> "{timeline}"
printf '%s env tab=%s agent=%s antigravity_agent=%s pwd=%s\\n' "$(date +%s%N)" "${{{tab}-}}" "${{{agent}-}}" "${{ANTIGRAVITY_AGENT-}}" "$PWD" >> "{timeline}.env"
exit 0
"""

DUMP_SH = """#!/bin/sh
# The probe's user hook: its event, stamped, into the timeline.
cat > /dev/null
printf '%s hook %s\\n' "$(date +%s%N)" "$1" >> "{timeline}"
[ "$1" = SessionStart ] && printf '%s\\n' '{{}}'
exit 0
"""

# Their Windows twins. The stamp is the process's own start: PowerShell takes a
# few hundred milliseconds to reach its first line.
PS1_HEAD = """$b = [Console]::In.ReadToEnd() -replace '[\\r\\n]', ' '
$ns = ([DateTimeOffset](Get-Process -Id $PID).StartTime).ToUnixTimeMilliseconds() * 1000000
function Add-Line($path, $text) {
  for ($i = 0; $i -lt 40; $i++) { try { [IO.File]::AppendAllText($path, "$text`n"); return } catch { Start-Sleep -Milliseconds 25 } }
}
"""
SL_PS1 = PS1_HEAD + """Add-Line @TIMELINE@ "$ns sl $b"
Add-Line (@TIMELINE@ + '.env') "$ns env tab=$env:@TAB@ agent=$env:@AGENT@ antigravity_agent=$env:ANTIGRAVITY_AGENT pwd=$PWD"
exit 0
"""
DUMP_PS1 = PS1_HEAD + """Add-Line @TIMELINE@ "$ns hook $($args[0])"
if ($args[0] -eq 'SessionStart') { [Console]::Out.WriteLine('{}') }
exit 0
"""


def write_exec(path, text):
    with open(path, "w") as f:
        f.write(text)
    os.chmod(path, 0o755)


def settings_path(home):
    return os.path.join(home, ".gemini", "antigravity-cli", "settings.json")


def register(home, status_line):
    """settings.json with the provider key the harness needs and `statusLine`."""
    cfg = settings_path(home)
    os.makedirs(os.path.dirname(cfg), exist_ok=True)
    doc = {"modelProvider": "gemini"}
    if status_line is not None:
        doc["statusLine"] = status_line
    common.write_json(cfg, doc)


def setup(home):
    """The hook, the timeline hook and the status-line script in a scratch home."""
    live, proof = prepare(home)
    timeline = os.path.join(home, "timeline.log")
    open(timeline, "w").close()
    # hooks.prepare wrote a dumping hook to hook.log; make it the stamping one
    # (the app's hook is untouched).
    if WINDOWS:
        def fill(text):
            return (text.replace("@TIMELINE@", ps_quote(timeline)).replace("@TAB@", common.ENV_PREFIX + "TAB_UID")
                    .replace("@AGENT@", common.ENV_PREFIX + "TAB_AGENT"))
        write_exec(os.path.join(home, "dump.ps1"), fill(DUMP_PS1))
        write_exec(os.path.join(home, "sl.ps1"), fill(SL_PS1))
        script = os.path.join(home, "sl.ps1").replace("\\", "/")
        return live, timeline, f'powershell -NoProfile -ExecutionPolicy Bypass -File "{script}"'
    write_exec(os.path.join(home, "dump.sh"), DUMP_SH.format(timeline=timeline))
    sl = os.path.join(home, "sl.sh")
    write_exec(sl, SL_SH.format(timeline=timeline, tab=common.ENV_PREFIX + "TAB_UID", agent=common.ENV_PREFIX + "TAB_AGENT"))
    return live, timeline, sl


def read_timeline(timeline, since_ns=0):
    """[(ns, 'sl'|'hook', payload dict | event name)] after `since_ns`."""
    out = []
    for line in open(timeline, encoding="utf8"):
        ns, kind, rest = (line.rstrip("\n").split(" ", 2) + [""])[:3]
        if not ns.isdigit() or int(ns) <= since_ns:
            continue
        if kind == "sl":
            try:
                out.append((int(ns), kind, json.loads(rest)))
            except ValueError:
                out.append((int(ns), kind, {"unparsable": rest[:80]}))
        else:
            out.append((int(ns), kind, rest))
    return sorted(out, key=lambda e: e[0]) if WINDOWS else out


def now_ns():
    return time.time_ns()


def show(timeline, live, uid, since_ns, what):
    """One step: the hook events and the status line's changes, in order."""
    rows = read_timeline(timeline, since_ns)
    print(f"--- {what}: turn record={_turn(live, uid)} runs={sum(1 for r in rows if r[1] == 'sl')}")
    last = None
    count = 0
    for ns, kind, body in rows:
        t = (ns - since_ns) // 1_000_000
        if kind == "hook":
            if last:
                print(f"    {last[0]:>6} ms  sl {last[1]} x{count}")
                last = None
            print(f"    {t:>6} ms  HOOK {body}")
            continue
        key = (body.get("agent_state"), body.get("tool_confirmation_pending"),
               (body.get("conversation_id") or "")[:8])
        if last and last[1] == key:
            count += 1
            continue
        if last:
            print(f"    {last[0]:>6} ms  sl {last[1]} x{count}")
        last, count = (t, key), 1
    if last:
        print(f"    {last[0]:>6} ms  sl {last[1]} x{count}")
    return now_ns()


def _turn(live, uid):
    try:
        return open(os.path.join(live, uid + ".turn")).read().split()[0]
    except (OSError, IndexError):
        return None


def main_approval(label, binp, port):
    name = "statusline-approval"
    shutil.rmtree(common.out_dir("antigravity", label, name), ignore_errors=True)
    home = common.out_dir("antigravity", label, name, "h")
    live, timeline, sl = setup(home)
    register(home, {"type": "command", "command": sl, "stack_with_default": True})
    uid = UIDS[0]
    r = TabAgy(label, name, port, binp, uid, home=home, ask=True)
    try:
        r.first_run()
        r.wait("? for shortcuts")
        time.sleep(2)
        mark = now_ns()
        print("turn", r.turn("plain turn"))
        mark = show(timeline, live, uid, mark - 20_000_000_000, "a plain turn (first_run included)")

        def approval(text, what, answer, wait=8):
            nonlocal mark
            cmd = json.dumps({"CommandLine": text, "toolSummary": what, "WaitMsBeforeAsync": 5000})
            r.type(f"STUB:CALL run_command {cmd}")
            r.keys("Enter")
            time.sleep(wait)
            r.cap(f"{what}-waiting")
            mark = show(timeline, live, uid, mark, f"{what}: waiting on its approval")
            time.sleep(1)
            mid = now_ns()
            r.keys(answer)
            r.wait("stub answer done", 25) if answer == "Enter" else time.sleep(6)
            time.sleep(3)
            r.cap(f"{what}-answered")
            show(timeline, live, uid, mid, f"{what}: answered with {answer}")
            mark = now_ns()

        approval("echo yes > yes.out", "approve", "Enter")
        approval("echo no > no.out", "refuse", "Escape")
        # An approval waiting while the turn is cancelled: Esc at the prompt is
        # the refusal above; here a second Esc after it, then the next turn.
        time.sleep(2)
        mark = now_ns()
        print("turn", r.turn("turn after the refusal"))
        mark = show(timeline, live, uid, mark - 1, "a turn after a refusal")
        r.type("STUB:SLOW 25 turn")
        r.keys("Enter")
        time.sleep(5)
        mid = now_ns()
        r.keys("Escape")
        time.sleep(6)
        r.cap("canceled")
        show(timeline, live, uid, mid - 5_000_000_000, "a streaming turn cancelled with Esc")
        # Last, the subagent's approval: the plan says the flag is true for a
        # child's approval too; a subagent is invoked and asked to run a command.
        print("yes ran:", os.path.exists(os.path.join(r.work, "yes.out")), "| no ran:",
              os.path.exists(os.path.join(r.work, "no.out")))
    finally:
        r.close()
    shapes = {}
    for _, kind, body in read_timeline(timeline):
        if kind == "sl":
            shapes.setdefault(body.get("agent_state"), set()).update(body.keys())
    print("agent_state values seen:", sorted(k for k in shapes if k))
    for k, v in sorted(shapes.items(), key=lambda kv: str(kv[0])):
        print(f"  keys in {k!r}:", sorted(v))
    with open(os.path.join(home, "last-payloads.json"), "w") as f:
        json.dump([b for _, k, b in read_timeline(timeline) if k == "sl"][-40:], f, indent=1)


def main_rate(label, binp, port):
    name = "statusline-rate"
    shutil.rmtree(common.out_dir("antigravity", label, name), ignore_errors=True)
    home = common.out_dir("antigravity", label, name, "h")
    live, timeline, sl = setup(home)
    register(home, {"type": "command", "command": sl, "stack_with_default": True})
    r = TabAgy(label, name, port, binp, UIDS[0], home=home)
    try:
        r.first_run()
        r.wait("? for shortcuts")
        time.sleep(3)
        idle0 = now_ns()
        time.sleep(10)
        idle1 = now_ns()
        # A tool call, then the answer held 12 s: the turn is working (spinner
        # redrawing) the whole time.
        r.type("STUB:HOLD 12 STUB:CALL update_steps " + json.dumps({"steps": [{"title": "One", "status": "in_progress"}]}))
        r.keys("Enter")
        time.sleep(2)
        work0 = now_ns()
        time.sleep(9)
        work1 = now_ns()
        r.wait("stub answer done", 30)
        time.sleep(2)
        # Typing: 40 characters, one at a time.
        typ0 = now_ns()
        for ch in "abcdefghijklmnopqrstuvwxyzabcdefghijklmn":
            r.type(ch)
            time.sleep(0.05)
        typ1 = now_ns()
    finally:
        r.close()
    events = read_timeline(timeline)
    rows = [(ns, b) for ns, k, b in events if k == "sl"]
    # The windows by the hook's own marks: SessionStart opens the turn, Stop closes it.
    start = next(ns for ns, k, b in events if k == "hook" and b == "SessionStart")
    stop = next(ns for ns, k, b in events if k == "hook" and b == "Stop")

    def count(a, b):
        n = sum(1 for ns, _ in rows if a < ns <= b)
        return n, round(n / max((b - a) / 1e9, 1e-9), 2)

    busiest = max((sum(1 for m, _ in rows if ns <= m < ns + 1_000_000_000) for ns, _ in rows), default=0)
    print("idle before the turn (runs, per second):", count(idle0, idle1))
    print("the turn, first prompt to Stop (runs, per second):", count(start, stop), f"over {(stop - start) / 1e9:.1f} s")
    print("typing 40 keys at the prompt (runs, per second):", count(typ0, typ1))
    print("most runs inside any one second:", busiest)
    print("first payload keys:", sorted(rows[0][1]) if rows else None)
    print("a working payload:", json.dumps(next((b for ns, b in rows if start < ns and b.get("agent_state") == "working"), None))[:700])


def main_compat(label, binp, port):
    cases = {
        "plain": {"type": "command", "command": "@SL@", "stack_with_default": True},
        "other-keys": {"type": "command", "command": "@SL@", "stack_with_default": True, "padding": 2, "refreshIntervalMs": 5, "x": [1]},
        "no-type": {"command": "@SL@", "stack_with_default": True},
        "bad-command": {"type": "command", "command": 5, "stack_with_default": True},
        "missing-binary": {"type": "command", "command": "/nonexistent/sl.sh", "stack_with_default": True},
        "no-stack": {"type": "command", "command": "@SL@"},
        "null": None,
    }
    for case, value in cases.items():
        name = f"statusline-compat-{case}"
        shutil.rmtree(common.out_dir("antigravity", label, name), ignore_errors=True)
        home = common.out_dir("antigravity", label, name, "h")
        live, timeline, sl = setup(home)
        if isinstance(value, dict):
            value = {k: (sl if v == "@SL@" else v) for k, v in value.items()}
        register(home, value)
        if case == "null":
            doc = json.load(open(settings_path(home)))
            doc["statusLine"] = None
            common.write_json(settings_path(home), doc)
        r = TabAgy(label, name, port, binp, UIDS[0], home=home)
        try:
            r.first_run()
            ok = r.wait("? for shortcuts", 20)
            time.sleep(2)
            turn = r.turn("compat turn") if ok else None
            r.cap("after")
            footer = [ln for ln in r.plain().splitlines() if ln.strip()][-3:]
        finally:
            r.close()
        runs = sum(1 for _, k, _ in read_timeline(timeline) if k == "sl")
        print(f"{case:<15} starts={ok} turn={turn} status-line runs={runs} footer={footer}")


def main_command(label, binp, port):
    from common import write_json  # noqa: F401  (kept beside the other probes' imports)
    q = lambda p: "'" + p.replace("'", "'\\''") + "'"
    for case in ("bare", "quoted", "arg"):
        name = f"statusline-command-{case}"
        shutil.rmtree(common.out_dir("antigravity", label, name), ignore_errors=True)
        home = common.out_dir("antigravity", label, name, "h")
        live, timeline, sl = setup(home)
        odd = os.path.join(home, "odd dir's")
        os.makedirs(odd)
        script = os.path.join(odd, "sl.sh")
        write_exec(script, SL_SH.format(timeline=timeline, tab=common.ENV_PREFIX + "TAB_UID", agent=common.ENV_PREFIX + "TAB_AGENT")
                   .replace('exit 0', 'printf "%s arg=%s\\n" "$(date +%s%N)" "$1" >> "{}.args"\nexit 0'.format(timeline)))
        command = {"bare": script, "quoted": q(script), "arg": f"{q(script)} first-arg"}[case]
        register(home, {"type": "command", "command": command, "stack_with_default": True})
        r = TabAgy(label, name, port, binp, UIDS[0], home=home)
        try:
            r.first_run()
            r.wait("? for shortcuts", 20)
            time.sleep(3)
        finally:
            r.close()
        runs = sum(1 for _, k, _ in read_timeline(timeline) if k == "sl")
        args = sorted({l.split(" ", 1)[1].strip() for l in open(timeline + ".args")}) if os.path.exists(timeline + ".args") else []
        print(f"{case:<7} command={command!r} runs={runs} args seen={args}")


if __name__ == "__main__":
    mode, label, binp, port = sys.argv[1], sys.argv[2], common.binary(sys.argv[3]), int(sys.argv[4])
    {"approval": main_approval, "rate": main_rate, "compat": main_compat, "command": main_command}[mode](label, binp, port)
