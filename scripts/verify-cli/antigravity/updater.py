"""Which `AGY_CLI_DISABLE_AUTO_UPDATE` values stop agy from replacing itself, on Linux.

    python3 -I scripts/verify-cli/antigravity/updater.py <label> <bin> <port> [wait-secs]
    → tmp/verify-cli/antigravity/<label>/updater/ (one writable copy and home per case)

Needs a <bin> that is *older* than the updater manifest's release, or nothing
can happen in any case (the `unset` row is the control: it must change). For
each of unset, `1` and `true` it gives a fresh *writable* copy of <bin> its own
scratch home, then runs an interactive launch (stub model) and, in a second
home with its own copy, `agy models`, and reports after `wait-secs` (default
240) whether each copy's sha512 changed. It downloads the newest release from
Google into those scratch copies only; no login, no model turn. Takes about
`wait-secs` and 2 GB under the label's folder.
"""
import hashlib
import os
import shutil
import signal
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

VAR = "AGY_CLI_DISABLE_AUTO_UPDATE"


def digest(path):
    h = hashlib.sha512()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()[:16]


def leftovers(root):
    """Processes whose HOME is under `root`: only what this probe started."""
    mark = f"HOME={root}".encode()
    found = []
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/environ", "rb") as f:
                if any(v.startswith(mark) for v in f.read().split(b"\0")):
                    found.append(int(pid))
        except OSError:
            pass
    return found


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, source, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    wait = int(sys.argv[4]) if len(sys.argv) > 4 else 240
    out = common.out_dir("antigravity", label, "updater")
    before = digest(source)
    stub = common.start_stub("stub_gemini.py", port, os.path.join(out, "stub.jsonl"))
    cases, tuis, procs = [], [], []
    try:
        for tag, value in (("unset", None), ("one", "1"), ("true", "true")):
            for action in ("tui", "models"):
                base = common.out_dir("antigravity", label, "updater", f"{tag}-{action}")
                binp = os.path.join(common.out_dir("antigravity", label, "updater", f"{tag}-{action}", "bin"), "agy")
                shutil.copyfile(source, binp)
                os.chmod(binp, 0o755)
                home = common.out_dir("antigravity", label, "updater", f"{tag}-{action}", "home")
                cfg = common.out_dir("antigravity", label, "updater", f"{tag}-{action}", "home", ".gemini", "antigravity-cli")
                common.write_json(os.path.join(cfg, "settings.json"), {"modelProvider": "gemini"})
                extra = {"GEMINI_API_KEY": "dummy", "GOOGLE_GEMINI_BASE_URL": f"http://127.0.0.1:{port}"}
                if value is not None:
                    extra[VAR] = value
                env = common.scratch_env(home, extra)
                if action == "tui":
                    tui = common.Tui(base, [binp], home, env, size=(80, 24), keep=wait + 60)
                    tuis.append(tui)
                else:
                    clean = common.clean_environ(env)
                    if value is None:
                        clean.pop(VAR, None)
                    with open(os.path.join(base, "models.txt"), "wb") as log:
                        procs.append(subprocess.Popen([binp, "models"], cwd=home, env=clean, stdin=subprocess.DEVNULL,
                                                      stdout=log, stderr=log, start_new_session=True))
                cases.append((tag, action, binp))
        time.sleep(wait)
        for tui in tuis:
            tui.cap("end")
        for tag, action, binp in cases:
            now = digest(binp) if os.path.exists(binp) else "gone"
            print(f"{tag:6} {action:7} {'REPLACED' if now != before else 'unchanged'}")
    finally:
        for tui in tuis:
            tui.close()
        for p in procs:
            if p.poll() is None:
                p.kill()
        time.sleep(1)
        for pid in leftovers(out):
            try:
                os.kill(pid, signal.SIGKILL)
                print("killed leftover", pid)
            except OSError:
                pass
        stub.terminate()


if __name__ == "__main__":
    main()
