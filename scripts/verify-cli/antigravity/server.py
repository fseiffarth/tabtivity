"""Antigravity's shared local server (1.6.0+): what a launch leaves behind, offline.

    python3 -I scripts/verify-cli/antigravity/server.py <label> <bin> <port>
    -> tmp/verify-cli/antigravity/<label>/server/ (frames, stub.jsonl, server.txt)

`Shared Server` defaults to `off`: a bare `agy` is standalone, and the app
passes no `--server`/`--no-server`. Runs, in one scratch home (a stub model,
a dummy key), and prints for each step the exit code, the output and every
process whose environment says that home (what the launch left running) plus
the unix sockets under it:

  status      `agy server status` and `agy --server -p hi` with no server (the
              flag must fail, not start one)
  bare        a bare TUI launch to its idle footer, one turn, then Ctrl+C twice:
              no `server` process may outlive the TUI, no new listener
  start/stop  `agy server start`, `status`, a `-p` turn on the default launch
              (still standalone), `agy server stop`: every process it started
              gone afterwards (killed by pid here if not, and said so). `start`
              needs a saved login ("requires saved CLI credentials", exit 1 in
              a scratch home), so with none this step shows only that refusal

<bin> must be a read-only copy (agy.py says why). Uses <port> and <port>+1. Only processes whose
environ carries this script's home are touched.
"""
import os
import signal
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402
from agy import Agy  # noqa: E402


def procs(home):
    """(pid, argv) of every process of ours whose HOME is `home`."""
    found = []
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/environ", "rb") as f:
                env = f.read().split(b"\0")
            if f"HOME={home}".encode() not in env:
                continue
            with open(f"/proc/{pid}/cmdline", "rb") as f:
                argv = f.read().replace(b"\0", b" ").decode(errors="replace").strip()
            found.append((int(pid), argv))
        except OSError:
            continue
    return sorted(found)


def sockets(home):
    r = subprocess.run(["find", home, "-type", "s"], capture_output=True, text=True)
    return [p for p in r.stdout.split("\n") if p]


def show(title, home):
    print(f"-- {title}: processes", [(p, a[:90]) for p, a in procs(home)] or "none")
    print(f"-- {title}: sockets", [os.path.relpath(s, home) for s in sockets(home)] or "none")


def main():
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    out = common.out_dir("antigravity", label, "server")
    # `a` only makes the home and the stub; its own launch (`--version`) exits at once
    a = Agy(label, "server", port, binp, args=["--version"], size=(80, 24))
    home, work = a.home, a.work
    env = common.clean_environ({**a.env, "AGY_CLI_DISABLE_AUTO_UPDATE": "true"})
    log = []

    def run(name, *args, timeout=60):
        r = subprocess.run([binp, *args], cwd=work, env=env, capture_output=True, text=True,
                           stdin=subprocess.DEVNULL, timeout=timeout)
        log.append(f"### {name}: agy {' '.join(args)}\nexit {r.returncode}\n{r.stdout}\n{r.stderr}\n")
        print(name, "exit", r.returncode, "|", (r.stdout + r.stderr).strip().replace("\n", " / ")[:160])
        return r

    try:
        show("start", home)
        run("status", "server", "status")
        run("server_flag", "--server", "-p", "say hi")
        show("after --server", home)
        # a bare TUI launch in the same home (its first-run screens first), its own stub
        b = Agy(label, "server-tui", port + 1, binp, args=[], size=(80, 24), home=home)
        try:
            b.first_run()
            b.wait("? for shortcuts", 30)
            b.type("hello")
            b.keys("Enter")
            b.wait("stub answer done", 30)
            b.cap("idle")
            show("bare tui idle", home)
            b.keys("C-c")
            b.keys("C-c")
        finally:
            b.close()
        time.sleep(3)
        show("after quit", home)
        run("start", "server", "start")
        time.sleep(2)
        show("after start", home)
        run("status2", "server", "status")
        run("turn_default", "-p", "say hi again")
        show("after -p", home)
        run("stop", "server", "stop")
        time.sleep(3)
        left = [(p, x) for p, x in procs(home) if not x.startswith("tmux")]
        show("after stop", home)
        for p, x in left:
            if "agy" in x or "antigravity" in x:
                print("left running, killed by pid:", p)
                os.kill(p, signal.SIGTERM)
    finally:
        with open(os.path.join(out, "server.txt"), "w") as f:
            f.write("\n".join(log))
        a.close()


if __name__ == "__main__":
    main()
