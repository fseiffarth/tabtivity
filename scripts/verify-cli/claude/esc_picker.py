"""Claude: an Esc meant for the `/model` picker that lands after it closed.

    python3 scripts/verify-cli/claude/esc_picker.py <label> <claude-bin> <port> [open|picked|late]

No login (`stub_anthropic.py`, its answers held back 9 s). A prompt, `/model`
while its turn has not answered yet, then `/effort high` and `Continue`, typed
as the phone types them (`agentInputWrites`: Ctrl+A Ctrl+K first). `open` closes
the picker with Esc, `picked` with Enter alone, `late` with Enter and an Esc
0.6 s behind it. Prints which prompts the last request still carries: `late`
loses the first one, which is why `pickerClose.ts` sends its Esc by the live
screen and never behind an answer. About 40 s a case.
Frames: tmp/verify-cli/claude/<label>/esc-picker-<case>/.
"""
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common  # noqa: E402
import resume_open  # noqa: E402

FIRST = "Write up a list of what needs manual tests"


def main():
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    case = sys.argv[4] if len(sys.argv) > 4 else "late"
    out = common.out_dir("claude", label, f"esc-picker-{case}")
    for name in ("home", "work"):
        subprocess.run(["rm", "-rf", os.path.join(out, name)], check=True)
    home, work, env = resume_open.setup(out, port)
    subprocess.run(["git", "init", "-q", work], check=True)
    config = os.path.join(home, ".claude.json")
    with open(config) as f:
        state = json.load(f)
    state["projects"][work].update(hasClaudeMdExternalIncludesApproved=False,
                                   hasClaudeMdExternalIncludesWarningShown=True)
    common.write_json(config, state)
    common.write_json(os.path.join(home, ".claude", "settings.json"),
                      {"apiKeyHelper": "echo sk-ant-stub-key", "tui": "default"})
    log = os.path.join(out, "stub.jsonl")
    open(log, "w").close()
    os.environ["STUB_DELAY"] = "9"
    stub = common.start_stub(os.path.join(common.HERE, "stub_anthropic.py"), port, log)
    t = common.Tui(out, [binp, "--model", "claude-stub"], work, env, size=(60, 30))

    def send(text):
        t.keys("C-a", "C-k", pause=0.05)
        t.type(text)
        t.keys("Enter")

    try:
        t.wait("auto mode on", 20)
        time.sleep(2)
        send(FIRST)
        time.sleep(1.5)
        send("/model")
        t.wait("Select model", 10)
        time.sleep(0.8)
        t.cap("picker")
        t.keys("Escape" if case == "open" else "Enter")
        if case == "late":
            time.sleep(0.6)
            t.keys("Escape")
        time.sleep(1.3)
        t.cap("closed")
        send("/effort high")
        time.sleep(2.5)
        t.cap("effort")
        send("Continue")
        time.sleep(20)
        t.cap("end")
    finally:
        t.close()
        stub.terminate()
    with open(log) as f:
        asked = [row for row in map(json.loads, f) if row.get("tools")]
    print(case, "requests:", [row["prompt"][-60:] for row in asked])
    records = []
    for base, _, names in os.walk(os.path.join(home, ".claude", "projects")):
        for name in names:
            if name.endswith(".jsonl"):
                with open(os.path.join(base, name)) as f:
                    records += [json.loads(line) for line in f]
    by_id = {row["uuid"]: row for row in records if row.get("uuid")}
    leaf = next((row for row in reversed(records) if row.get("type") in ("user", "assistant")), None)
    chain = []
    while leaf:
        content = (leaf.get("message") or {}).get("content")
        if leaf.get("type") == "user" and isinstance(content, str):
            chain.insert(0, content[:60])
        leaf = by_id.get(leaf.get("parentUuid"))
    print(case, "conversation:", chain)
    kept = any(text.startswith(FIRST) for text in chain)
    print(case, "first prompt:", "kept" if kept else "LOST")


if __name__ == "__main__":
    main()
