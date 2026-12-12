"""What `agy login` prints, in a scratch home, so a release that moves it is seen.

    python3 -I scripts/verify-cli/antigravity/login.py <label> <bin>

`agy login` exists from 1.5.28 (1.5.27 answers `unexpected argument "login"`,
exit 2). Runs, on a scratch home that holds no login:

  agy login --status       exit 0 signed in, 1 not; the words are not read
  agy login --no-browser   on a pty at 42 and 80 columns: the intro line, the
                           Google link (one line, which a pane wraps), then
                           `Paste the authorization code (or full callback URL)
                           and press Enter:`; an empty line is read past,
                           and the end of input ends it with `Error: login
                           cancelled: no authorization code was entered`
                           (exit 1)

Prints each run's exit code and output, the output at both widths as the rows a
pane of that width shows (what the phone's sign-in reader gets), and writes
`tmp/verify-cli/antigravity/<label>/login.txt`. The link's client id, challenge
and state are replaced with placeholders in everything printed or written: the
real ones belong to the CLI and never go into a fixture. No sign-in is
completed and no real login is used or copied, so the *success* output is not
something this script can see (`agy login --no-browser` with a throwaway
account is the one run that would show it; `agy login --status` after it must
exit 0).
"""
import fcntl
import os
import pty
import re
import select
import struct
import subprocess
import sys
import termios
import textwrap
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

label, binp = sys.argv[1], common.binary(sys.argv[2])
home = common.out_dir("antigravity", label, "h-login")
env = common.clean_environ(common.scratch_env(home))
HIDE = re.compile(r"(client_id|code_challenge|state)=[^&\s]+")


def hide(text):
    return HIDE.sub(lambda m: f"{m.group(1)}=<{m.group(1)}>", text)


def plain(args):
    run = subprocess.run([binp, *args], env=env, cwd=home, capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
    return [f"$ agy {' '.join(args)}  -> exit {run.returncode}", "stdout:", hide(run.stdout.rstrip()), "stderr:", hide(run.stderr.rstrip()), ""]


def on_pty(args, cols, rows=30, answer=b"\r", wait_for=b"press Enter:"):
    """Run on a pty of `cols` columns, send `answer` once the paste prompt shows, then end the input."""
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    proc = subprocess.Popen([binp, *args], env=env, cwd=home, stdin=slave, stdout=slave, stderr=slave, close_fds=True)
    os.close(slave)
    data, sent, end = b"", False, time.time() + 20
    while time.time() < end:
        ready, _, _ = select.select([master], [], [], 0.5)
        if ready:
            try:
                chunk = os.read(master, 4096)
            except OSError:
                break
            if not chunk:
                break
            data += chunk
        if not sent and wait_for in data:
            os.write(master, answer)
            sent = time.time()
        # An empty line does not end it (it reads on); the end of input does.
        elif sent and sent is not True and time.time() - sent > 1.5:
            os.write(master, b"\x04")
            sent = True
        if proc.poll() is not None and not ready:
            break
    try:
        code = proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        code = None
    os.close(master)
    return code, data.decode("utf-8", "replace").replace("\r\n", "\n")


def pane_rows(text, cols):
    """The rows a pane `cols` wide shows: every printed line cut hard at the width."""
    out = []
    for line in text.split("\n"):
        out += textwrap.wrap(line, cols, drop_whitespace=False, replace_whitespace=False, break_long_words=True, break_on_hyphens=False) or [""]
    return out


out = plain(["login", "--status"]) + plain(["login", "--help"])
for cols in (80, 42):
    code, text = on_pty(["login", "--no-browser"], cols)
    out += [f"$ agy login --no-browser  (pty, {cols} columns, an empty line, then end of input)  -> exit {code}", hide(text.rstrip()), ""]
    out += [f"rows a {cols}-column pane shows (what the phone reads):"] + [f"| {row}" for row in pane_rows(hide(text.rstrip()), cols)] + [""]
text = "\n".join(out)
print(text)
with open(os.path.join(common.out_dir("antigravity", label), "login.txt"), "w") as handle:
    handle.write(text + "\n")
