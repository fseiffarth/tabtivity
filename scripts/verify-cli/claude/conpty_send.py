"""Windows: whether Claude submits a prompt typed the way the Chat types it, even
when it reads the words and the Enter in one go.

    python scripts/verify-cli/claude/conpty_send.py <port> <claude.exe> <label> [stall-secs] [cr|key] [case ...]
    → tmp/verify-cli/claude/<label>/conpty_send/, one line of results

`chat_send.py` for Windows (no tmux there): Claude runs in a pseudoconsole in a
scratch home against `stub_anthropic.py`, no login, no paid turn. `stall-secs`
(default 0.6) suspends Claude while the writes go in, so it reads them together;
0 does not. `cr` submits with a carriage return, `key` (default) with
`ENTER_KEY_CODE` of `shared/agentComposer.ts`. Expected on 2.1.352: `key` submits
every case; `cr` with a stall leaves `long` in the box, its Enter a line break.
`backslash` and `emoji` end in what keeps the Enter to itself and carry the space
`agentInputWrites` adds. Set PYTHONUTF8=1.
"""
import ctypes as C
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from ctypes import wintypes as W

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
sys.path.insert(0, os.path.join(HERE, ".."))
import common  # noqa: E402

CASES = {"short": "{k} say hi {k}", "long": "{k} " + "padding words here " * 20 + "{k}",
         "multi": "{k} one\ntwo\nthree {k}", "backslash": "{k} look in C:\\foo\\", "emoji": "{k} smile :sm"}

k32 = C.WinDLL("kernel32", use_last_error=True)


class COORD(C.Structure):
    _fields_ = [("X", C.c_short), ("Y", C.c_short)]


class STARTUPINFO(C.Structure):
    _fields_ = [("cb", W.DWORD), ("r1", W.LPWSTR), ("desktop", W.LPWSTR), ("title", W.LPWSTR), ("nums", W.DWORD * 8),
                ("show", W.WORD), ("r2", W.WORD), ("r3", C.c_void_p), ("i", W.HANDLE), ("o", W.HANDLE), ("e", W.HANDLE)]


class STARTUPINFOEX(C.Structure):
    _fields_ = [("s", STARTUPINFO), ("attrs", C.c_void_p)]


class PROCESS_INFORMATION(C.Structure):
    _fields_ = [("process", W.HANDLE), ("thread", W.HANDLE), ("pid", W.DWORD), ("tid", W.DWORD)]


k32.CreatePseudoConsole.argtypes = [COORD, W.HANDLE, W.HANDLE, W.DWORD, C.POINTER(C.c_void_p)]
k32.CreatePseudoConsole.restype = C.c_long
k32.InitializeProcThreadAttributeList.argtypes = [C.c_void_p, W.DWORD, W.DWORD, C.POINTER(C.c_size_t)]
k32.UpdateProcThreadAttribute.argtypes = [C.c_void_p, W.DWORD, C.c_size_t, C.c_void_p, C.c_size_t, C.c_void_p, C.c_void_p]
k32.CreateProcessW.argtypes = [W.LPCWSTR, W.LPWSTR, C.c_void_p, C.c_void_p, W.BOOL, W.DWORD, C.c_void_p, W.LPCWSTR,
                               C.c_void_p, C.c_void_p]
k32.WriteFile.argtypes = [W.HANDLE, C.c_char_p, W.DWORD, C.POINTER(W.DWORD), C.c_void_p]
k32.ReadFile.argtypes = [W.HANDLE, C.c_void_p, W.DWORD, C.POINTER(W.DWORD), C.c_void_p]
k32.CloseHandle.argtypes = [W.HANDLE]


class Pty:
    """`argv` in a pseudoconsole of its own."""

    def __init__(self, argv, cwd, env):
        in_r, self.in_w, self.out_r, out_w = W.HANDLE(), W.HANDLE(), W.HANDLE(), W.HANDLE()
        assert k32.CreatePipe(C.byref(in_r), C.byref(self.in_w), None, 0)
        assert k32.CreatePipe(C.byref(self.out_r), C.byref(out_w), None, 0)
        console = C.c_void_p()
        assert k32.CreatePseudoConsole(COORD(120, 40), in_r, out_w, 0, C.byref(console)) == 0
        k32.CloseHandle(in_r)
        k32.CloseHandle(out_w)
        size = C.c_size_t()
        k32.InitializeProcThreadAttributeList(None, 1, 0, C.byref(size))
        self.attrs = C.create_string_buffer(size.value)
        assert k32.InitializeProcThreadAttributeList(self.attrs, 1, 0, C.byref(size))
        assert k32.UpdateProcThreadAttribute(self.attrs, 0, 0x20016, console, C.sizeof(C.c_void_p), None, None)
        si, pi = STARTUPINFOEX(), PROCESS_INFORMATION()
        si.s.cb, si.s.nums[7] = C.sizeof(STARTUPINFOEX), 0x100
        si.s.i = si.s.o = si.s.e = W.HANDLE(-1)
        si.attrs = C.cast(self.attrs, C.c_void_p)
        block = "".join(f"{a}={b}\0" for a, b in sorted(env.items(), key=lambda x: x[0].upper())) + "\0"
        if not k32.CreateProcessW(argv[0], C.create_unicode_buffer(subprocess.list2cmdline(argv)), None, None, False,
                                  0x80400, C.create_unicode_buffer(block), cwd, C.byref(si), C.byref(pi)):
            raise C.WinError(C.get_last_error())
        self.process, self.pid, self.out, self.last = pi.process, pi.pid, b"", time.time()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        buf, n = C.create_string_buffer(65536), W.DWORD()
        while k32.ReadFile(self.out_r, buf, 65536, C.byref(n), None) and n.value:
            self.out += buf.raw[:n.value]
            self.last = time.time()
            if b"\x1b[c" in buf.raw[:n.value]:
                self.write("\x1b[?1;2c")

    def write(self, text):
        data = text.encode()
        k32.WriteFile(self.in_w, data, len(data), C.byref(W.DWORD()), None)

    def quiet(self, secs, cap):
        end = time.time() + cap
        while time.time() < end and time.time() - self.last < secs:
            time.sleep(0.05)

    def stall(self, secs):
        C.windll.ntdll.NtSuspendProcess(self.process)
        threading.Timer(secs, lambda: C.windll.ntdll.NtResumeProcess(self.process)).start()

    def close(self):
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(self.pid)], capture_output=True)


def writes(case, text, enter):
    """agentInputWrites(text, false, "claude"), the last as the pane's Enter."""
    out = ["\x01\x0b"]
    for i, line in enumerate(text.split("\n")):
        out += (["\n"] if i else []) + [line[s:s + 256] for s in range(0, len(line), 256)]
    return out + ([" "] if case in ("backslash", "emoji") else []) + [enter]


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    port, binp, label = int(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3]
    stall = float(sys.argv[4]) if len(sys.argv) > 4 else 0.6
    enter = "\r" if sys.argv[5:6] == ["cr"] else "\x1b[13u"
    out = os.path.join(os.environ.get("VERIFY_OUT", os.path.join(ROOT, "tmp", "verify-cli")), "claude", label, "conpty_send")
    home, work, log = os.path.join(out, "home"), os.path.join(out, "work"), os.path.join(out, "stub.jsonl")
    config = os.path.join(home, ".claude")
    for folder in (config, work):
        os.makedirs(folder, exist_ok=True)
    open(log, "w").close()
    with open(os.path.join(config, "settings.json"), "w") as f:
        json.dump({"apiKeyHelper": "echo sk-ant-stub-key"}, f)
    with open(os.path.join(config, ".claude.json"), "w") as f:
        json.dump({"hasCompletedOnboarding": True, "theme": "dark", "numStartups": 5}, f)
    drop = ("CLAUDE", "ANTHROPIC", common.ENV_PREFIX, common.LEGACY_ENV_PREFIX)
    env = {a: b for a, b in os.environ.items() if not a.upper().startswith(drop)}
    env.update(HOME=home, USERPROFILE=home, CLAUDE_CONFIG_DIR=config, ANTHROPIC_BASE_URL=f"http://127.0.0.1:{port}",
               CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", DISABLE_AUTOUPDATER="1", CLAUDE_CODE_MAX_RETRIES="0",
               TERM="xterm-256color", COLORTERM="truecolor")
    stub = subprocess.Popen([shutil.which("python"), os.path.join(HERE, "..", "stub_anthropic.py"), str(port), log])
    pty = Pty([binp, "--model", "haiku"], work, env)
    results = []

    def arrived(key):
        with open(log, encoding="utf8") as f:
            return any(key in r.get("prompt", "") and r.get("tools") for r in map(json.loads, f))

    try:
        time.sleep(3)
        pty.quiet(1.5, 20)
        if b"trust" in pty.out.lower():
            # Inside this repo the question's first row is `No, exit`.
            text = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]|\s", "", pty.out.decode("utf8", "replace"))
            for key in (["\x1b[B", "\r"] if "❯No" in text else ["\r"]):
                pty.write(key)
                time.sleep(0.5)
            time.sleep(3)
            # Then this repo's CLAUDE.md imports: `No` is enough here.
            if b"imports" in pty.out:
                pty.write("\r")
                time.sleep(2)
        for i, case in enumerate(sys.argv[6:] or list(CASES)):
            pty.quiet(0.8, 10)
            key = f"K{i}Z"
            ws = writes(case, CASES[case].format(k=key), enter)
            if stall:
                pty.stall(stall)
            for j, w in enumerate(ws):
                pty.write(w)
                time.sleep(0.2 if j + 2 == len(ws) else 0.024)
            end = time.time() + 4
            while time.time() < end and not arrived(key):
                time.sleep(0.05)
            results.append(f"{case}:{'ok' if arrived(key) else 'STUCK'}")
            if not arrived(key):
                pty.write("\x1b")
                time.sleep(0.3)
                pty.write("\x01\x0b")
    finally:
        pty.close()
        stub.terminate()
        with open(os.path.join(out, "out.bin"), "wb") as f:
            f.write(pty.out)
    print(label, f"stall={stall}", "cr" if enter == "\r" else "key", *results, flush=True)


if __name__ == "__main__":
    main()
