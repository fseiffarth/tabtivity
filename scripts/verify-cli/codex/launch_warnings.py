"""Codex: which `-c` overrides the TUI warns about at launch (0.179.0: "deprecated").

    python3 scripts/verify-cli/codex/launch_warnings.py <label> <bin> [key=value ...]
    → tmp/verify-cli/codex/<label>/launch_warnings/<key>.esc (the warnings view), a report on stdout

One TUI launch per override (offline: the local Ollama provider as `screens.sh`,
`--no-daemon`, a fresh home whose work folder is its own git root), plus one
with no override as the baseline. The footer's `⚠ N warnings · f2 to view` is
read at the idle composer; when N is above the baseline, F2 opens the warnings
and each entry that says "deprecated" is printed. Default keys are the ones the
app passes (`agent_defaults.rs`, `local_drivers.rs`, `assistant.rs`'s pin).
No model call. Checklist §1.2: a key listed here is one the app may have to
move into the agent home's `config.toml` (or a dedicated flag) one day.
"""
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402

KEYS = [
    'model_reasoning_effort="none"', 'web_search="live"', 'approvals_reviewer="auto_review"',
    "features.multi_agent=false", "features.goals=false", 'oss_provider="ollama"',
    'developer_instructions="x"', 'tui.status_line=["model-name"]', 'projects."/work".trust_level="trusted"',
]
FOOTER = re.compile(r"⚠ (\d+) warnings?")
ENTRY = re.compile(r"Warnings · (\d+) of (\d+)")


def launch(binp, label, key, model):
    base = common.out_dir("codex", label, "launch_warnings")
    home = os.path.join(base, f"h-{abs(hash(key)) % 10**8}")
    work = os.path.join(home, "work")
    os.makedirs(os.path.join(home, ".codex"), exist_ok=True)
    os.makedirs(work, exist_ok=True)
    subprocess.run(["git", "init", "-q", work], check=True)
    env = common.scratch_env(home, {"CODEX_HOME": os.path.join(home, ".codex")})
    argv = [binp, "--no-daemon", "-c", 'model_provider="ollama"', "-m", model]
    if key:
        argv += ["-c", key]
    t = common.Tui(base, argv, work, env, size=(100, 40))
    try:
        time.sleep(6)
        t.keys("Enter")  # the trust question
        if not t.wait("Ask Codex", 30):
            return None, []
        time.sleep(2)
        m = FOOTER.search(t.plain())
        count = int(m.group(1)) if m else 0
        texts = []
        if count:
            t.keys("F2")
            time.sleep(1.5)
            for _ in range(count):
                screen = t.plain()
                head = ENTRY.search(screen)
                if not head:
                    break
                texts.append(" ".join(screen.split("Startup", 1)[-1].split("k keep")[0].split()))
                if head.group(1) == head.group(2):
                    break
                t.keys("Right", pause=0.6)
            t.cap(re.sub(r"\W+", "_", key or "baseline"))
        return count, texts
    finally:
        t.close()


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    label, binp = sys.argv[1], common.binary(sys.argv[2])
    keys = sys.argv[3:] or KEYS
    model = os.environ.get("VERIFY_MODEL", "nemotron-3.5-bolt:e4b")
    base_count, base_texts = launch(binp, label, "", model)
    print(f"{label} baseline: {base_count} warning(s) {base_texts}")
    for key in keys:
        count, texts = launch(binp, label, key, model)
        new = [x for x in texts if x not in base_texts]
        print(f"{'WARNS ' if new else 'quiet '} {key}: {count} warning(s); new: {new}")


if __name__ == "__main__":
    main()
