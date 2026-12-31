"""`common.Tui` for Windows: a pseudoconsole instead of tmux. Not run directly.

The CLI runs in a pseudoconsole, as the app's own Windows panes do. `screen.mjs`
(the repo's xterm in Node) is the screen: it draws the output, answers the
terminal queries, and hands back frames shaped like `tmux capture-pane -pe`,
so parsers/frames.probe.ts replays them like the Linux ones.

Key names are tmux's. What a pseudoconsole cannot show: anything about tmux
itself (its scrollback, its key encoding).
"""
import base64
import ctypes as C
import http.server
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
from ctypes import wintypes as W

HERE = os.path.dirname(os.path.abspath(__file__))
KEYS = {"Enter": "\r", "Escape": "\x1b", "Tab": "\t", "BTab": "\x1b[Z", "Space": " ", "BSpace": "\x7f",
        "DC": "\x1b[3~", "IC": "\x1b[2~", "PageUp": "\x1b[5~", "PPage": "\x1b[5~", "PageDown": "\x1b[6~", "NPage": "\x1b[6~"}
ARROWS = {"Up": "A", "Down": "B", "Right": "C", "Left": "D", "Home": "H", "End": "F"}
MODS = {"S": 1, "M": 2, "C": 4}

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
k32.ResizePseudoConsole.argtypes = [C.c_void_p, COORD]
k32.ResizePseudoConsole.restype = C.c_long
k32.InitializeProcThreadAttributeList.argtypes = [C.c_void_p, W.DWORD, W.DWORD, C.POINTER(C.c_size_t)]
k32.UpdateProcThreadAttribute.argtypes = [C.c_void_p, W.DWORD, C.c_size_t, C.c_void_p, C.c_size_t, C.c_void_p, C.c_void_p]
k32.CreateProcessW.argtypes = [W.LPCWSTR, W.LPWSTR, C.c_void_p, C.c_void_p, W.BOOL, W.DWORD, C.c_void_p, W.LPCWSTR,
                               C.c_void_p, C.c_void_p]
k32.WriteFile.argtypes = [W.HANDLE, C.c_char_p, W.DWORD, C.POINTER(W.DWORD), C.c_void_p]
k32.ReadFile.argtypes = [W.HANDLE, C.c_void_p, W.DWORD, C.POINTER(W.DWORD), C.c_void_p]
k32.WaitForSingleObject.argtypes = [W.HANDLE, W.DWORD]
k32.GetExitCodeProcess.argtypes = [W.HANDLE, C.POINTER(W.DWORD)]
k32.CloseHandle.argtypes = [W.HANDLE]


def key_bytes(name):
    """A tmux key name as the bytes a terminal sends; any other text is itself."""
    mods, base = 0, name
    while re.match(r"[SMC]-.", base):
        mods |= MODS[base[0]]
        base = base[2:]
    if base in ARROWS:
        return f"\x1b[1;{mods + 1}{ARROWS[base]}" if mods else f"\x1b[{ARROWS[base]}"
    if mods & 1 and base == "Tab":
        base = "BTab"
    out = KEYS.get(base, base)
    if mods & 4 and len(out) == 1:
        out = "\x00" if out == " " else chr(ord(out.upper()) & 0x1F)
    return "\x1b" + out if mods & 2 else out


def key_records(text):
    """`text` with each non-ASCII character as win32-input-mode key records
    (`CSI Vk;Sc;Uc;Kd;Cs;Rc _`, one per UTF-16 unit, down and up). The console
    turns plain “ or ─ into an Alt+numpad entry, which Antigravity drops."""
    out = ""
    for ch in text:
        raw = ch.encode("utf-16-le")
        units = [int.from_bytes(raw[i:i + 2], "little") for i in range(0, len(raw), 2)]
        out += ch if ch < "\x80" else "".join(f"\x1b[0;0;{u};{down};0;1_" for u in units for down in (1, 0))
    return out


class ConPty:
    def __init__(self, argv, cwd, env, cols, rows, on_data, on_exit):
        in_r, self.in_w, self.out_r, out_w = W.HANDLE(), W.HANDLE(), W.HANDLE(), W.HANDLE()
        if not (k32.CreatePipe(C.byref(in_r), C.byref(self.in_w), None, 0)
                and k32.CreatePipe(C.byref(self.out_r), C.byref(out_w), None, 0)):
            raise C.WinError(C.get_last_error())
        self.console = C.c_void_p()
        if k32.CreatePseudoConsole(COORD(cols, rows), in_r, out_w, 0, C.byref(self.console)) != 0:
            raise OSError("CreatePseudoConsole failed")
        k32.CloseHandle(in_r)
        k32.CloseHandle(out_w)
        size = C.c_size_t()
        k32.InitializeProcThreadAttributeList(None, 1, 0, C.byref(size))
        self.attrs = C.create_string_buffer(size.value)
        k32.InitializeProcThreadAttributeList(self.attrs, 1, 0, C.byref(size))
        k32.UpdateProcThreadAttribute(self.attrs, 0, 0x20016, self.console, C.sizeof(C.c_void_p), None, None)
        si, pi = STARTUPINFOEX(), PROCESS_INFORMATION()
        si.s.cb, si.s.nums[7] = C.sizeof(STARTUPINFOEX), 0x100
        si.s.i = si.s.o = si.s.e = W.HANDLE(-1)
        si.attrs = C.cast(self.attrs, C.c_void_p)
        block = "".join(f"{a}={b}\0" for a, b in sorted(env.items(), key=lambda x: x[0].upper())) + "\0"
        if not k32.CreateProcessW(None, C.create_unicode_buffer(subprocess.list2cmdline(argv)), None, None, False,
                                  0x80400, C.create_unicode_buffer(block), cwd, C.byref(si), C.byref(pi)):
            raise C.WinError(C.get_last_error())
        self.process, self.pid = pi.process, pi.pid
        self.on_data, self.on_exit = on_data, on_exit
        for loop in (self._read, self._wait):
            threading.Thread(target=loop, daemon=True).start()

    def _read(self):
        buf, n = C.create_string_buffer(65536), W.DWORD()
        while k32.ReadFile(self.out_r, buf, 65536, C.byref(n), None) and n.value:
            self.on_data(buf.raw[:n.value])

    def _wait(self):
        k32.WaitForSingleObject(self.process, 0xFFFFFFFF)
        code = W.DWORD()
        k32.GetExitCodeProcess(self.process, C.byref(code))
        time.sleep(0.5)
        self.on_exit(code.value)

    def write(self, text):
        # After its first key record the console holds a lone Escape back as the
        # start of the next one, so from then on Escape goes as a record too.
        self.records = getattr(self, "records", False) or "\x1b[0;0;" in text
        if self.records and text == "\x1b":
            text = "\x1b[27;1;27;1;0;1_\x1b[27;1;27;0;0;1_"
        data = text.encode()
        k32.WriteFile(self.in_w, data, len(data), C.byref(W.DWORD()), None)

    def resize(self, cols, rows):
        k32.ResizePseudoConsole(self.console, COORD(cols, rows))

    def close(self):
        # Only this probe's own process tree.
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(self.pid)], capture_output=True)


class WinTui:
    """The members of `common.Tui` the probes use, over a pseudoconsole."""

    def __init__(self, out, argv, cwd, env, size):
        self.out = out
        self.cols, self.rows = size
        self._lock, self._answer = threading.Lock(), threading.Event()
        self._reply, self._record, self._seen, self._server = None, None, b"", None
        self.screen = subprocess.Popen([shutil.which("node"), os.path.join(HERE, "screen.mjs"), str(self.cols), str(self.rows)],
                                       stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf8")
        self.pty = None
        threading.Thread(target=self._replies, daemon=True).start()
        self._ask(False, 60)  # the screen is up before the CLI asks it anything
        self.pty = ConPty(argv, cwd, env, self.cols, self.rows, self._draw,
                          lambda code: self._draw(f"\r\nEXITED {code}\r\n".encode()))

    def _tell(self, **msg):
        with self._lock:
            try:
                self.screen.stdin.write(json.dumps(msg) + "\n")
                self.screen.stdin.flush()
            except (OSError, ValueError):
                pass  # closed

    def _draw(self, data):
        with self._lock:
            if self._record:
                self._record.write(data)
            else:
                self._seen += data
        self._tell(write=base64.b64encode(data).decode())

    def _replies(self):
        for line in self.screen.stdout:
            msg = json.loads(line)
            if "input" in msg and self.pty:
                self.pty.write(msg["input"])
            elif "frame" in msg:
                self._reply = msg
                self._answer.set()

    def _ask(self, styled, secs=30):
        self._answer.clear()
        self._tell(frame=styled)
        if not self._answer.wait(secs):
            raise RuntimeError("screen.mjs did not answer")
        return self._reply

    def plain(self):
        return self._ask(False)["frame"]

    def cap(self, name):
        frame = self._ask(True)["frame"]
        with open(os.path.join(self.out, f"{name}@{self.cols}x{self.rows}.esc"), "w", encoding="utf8", newline="\n") as f:
            f.write(frame)
        return frame

    def wait(self, text, secs=30):
        end = time.time() + secs
        while time.time() < end:
            if text in self.plain():
                return True
            time.sleep(0.25)
        return False

    def keys(self, *k, pause=0.25):
        for x in k:
            self.pty.write(key_bytes(x))
            time.sleep(pause)

    def send_keys(self, *k):
        literal = k[:1] == ("-l",)
        self.pty.write("".join(k[1:] if literal else map(key_bytes, k)))

    def write(self, text):
        """The exact bytes, one write, no pause."""
        self.pty.write(text)

    def record(self, path):
        """Append everything the CLI writes (from its start) to `path`."""
        with self._lock:
            self._record = open(path, "ab", buffering=0)
            self._record.write(self._seen)

    def whole(self):
        """The pane's scrollback and screen, plain."""
        return self._ask("whole")["frame"]

    def type(self, text):
        self.pty.write(text)
        time.sleep(0.4)

    def size(self, cols, rows):
        self.cols, self.rows = cols, rows
        self._tell(size=[cols, rows])
        self.pty.resize(cols, rows)
        time.sleep(1.2)

    @property
    def sock(self):
        """What `common.Tui.sock` is to pane.mjs: here a loopback URL (random
        path) that answers `capture-pane -p` and `send-keys -H|-l`."""
        if self._server:
            return self._server.url
        pane, path = self, f"/{secrets.token_hex(16)}"

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(self):
                if self.path != path:
                    return self.send_error(404)
                cmd, *args = json.loads(self.rfile.read(int(self.headers["content-length"])))
                out = b""
                if cmd == "capture-pane":
                    out = (pane.plain().rstrip("\n") + "\n").encode()
                elif "-l" in args:
                    pane.pty.write(args[-1])
                else:
                    pane.pty.write(bytes(int(x, 16) for x in args[args.index("-H") + 1:]).decode())
                self.send_response(200)
                self.send_header("content-length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)

        self._server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.url = f"http://127.0.0.1:{self._server.server_port}{path}"
        threading.Thread(target=self._server.serve_forever, daemon=True).start()
        return self._server.url

    def history(self):
        return str(self._ask(False)["history"])

    def close(self):
        if self._server:
            self._server.shutdown()
        self.pty.close()
        self.screen.kill()
