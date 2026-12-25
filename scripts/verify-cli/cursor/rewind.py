"""Cursor's `/rewind`, probed without a login: a stub backend, a scratch home.

    python3 scripts/verify-cli/cursor/rewind.py <label> <bin> [--only CASE ...]

`<bin>` is a build's `cursor-agent-sea`. Nothing reaches Cursor's servers: the
CLI is pointed at a loopback stub (`--endpoint`), signed in with a made-up token,
and its HTTP proxies are unset. The stub speaks just enough of
`agent.v1.AgentService` over HTTP/1.1 (`network.useHttp1ForAgent`: `RunSSE` down,
`BidiAppend` up) to answer a prompt, and builds the chat's state the way
`cursor_session.rs` reads it. A prompt holding `WRITE <name>` makes the CLI
write that file itself; one holding `SLOW` leaves the turn running for a while.

The checkpoint's shape is the stub's (Cursor's server writes it for a real chat):
each prompt's `conversation_state_blob_id` names the state before it, which is
what `/rewind` lists and goes back to.

Every case but `screens` plays the app's own walk
(`mobile-web/src/terminal/rewind/cursor.ts`, bundled with rolldown) on the CLI,
then sends a new prompt and checks what the CLI sent as its conversation, the
files and the store.

Frames land in tmp/verify-cli/cursor/<label>/rewind-<case>/; the last lines say
what each case found. Read the store after a run with `reads_a_real_cursor_store`
(README), `CURSOR_PROBE_HOME=<label>/h-rewind-<case>`.
"""
import argparse
import base64
import glob
import gzip
import hashlib
import http.server
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tui_screens  # noqa: E402

common = tui_screens.common


# ── protobuf ────────────────────────────────────────────────────────────────

def varint(n):
    out = bytearray()
    while n > 127:
        out.append(n & 127 | 128)
        n >>= 7
    out.append(n)
    return bytes(out)


def pb(*fields):
    """`(number, value)` pairs: an int is a varint, the rest length-delimited."""
    out = b""
    for number, value in fields:
        if isinstance(value, int):
            out += varint(number << 3) + varint(value)
        else:
            data = value.encode() if isinstance(value, str) else value
            out += varint(number << 3 | 2) + varint(len(data)) + data
    return out


def parse(data):
    out, at = [], 0

    def read():
        nonlocal at
        n = shift = 0
        while True:
            byte = data[at]
            at += 1
            n |= (byte & 127) << shift
            shift += 7
            if byte < 128:
                return n
    while at < len(data):
        key = read()
        kind = key & 7
        if kind == 0:
            out.append((key >> 3, read()))
        elif kind == 2:
            size = read()
            out.append((key >> 3, data[at:at + size]))
            at += size
        else:
            size = 8 if kind == 1 else 4
            out.append((key >> 3, data[at:at + size]))
            at += size
    return out


def field(data, *path):
    """The last value at a path of field numbers, or None."""
    for number in path:
        found = [v for n, v in parse(data) if n == number]
        if not found:
            return None
        data = found[-1]
    return data


# ── the stub backend ────────────────────────────────────────────────────────

class Run:
    """One turn's stream: what the CLI appended, and a way to wait for more."""

    def __init__(self):
        self.messages, self.changed = [], threading.Condition()

    def add(self, seq, data):
        with self.changed:
            self.messages.append((seq, data))
            self.changed.notify_all()

    def wait(self, pick, secs=20):
        end = time.time() + secs
        with self.changed:
            while True:
                for _, data in sorted(self.messages):
                    got = pick(data)
                    if got is not None:
                        return got
                if not self.changed.wait(max(0, end - time.time())):
                    return None


RUNS, LOCK = {}, threading.Lock()


def run_of(request_id):
    with LOCK:
        return RUNS.setdefault(request_id, Run())


MODEL = pb((1, "stub"), (3, "stub"), (4, "Stub"), (5, "Stub"), (6, "stub"))
UNARY = {
    "GetUsableModels": pb((1, MODEL)),
    "GetDefaultModelForCli": pb((1, MODEL)),
    "GetMe": pb((1, "auth0|probe"), (2, 1), (3, "probe@example.invalid")),
    "NameAgent": pb((1, "Probe chat")),
}


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length") or 0)) if self.headers.get("content-length") else self.chunks()
        if self.headers.get("content-encoding") == "gzip":
            body = gzip.decompress(body)
        method = self.path.rsplit("/", 1)[-1]
        self.server.seen.append(method)
        if method == "RunSSE":
            return self.stream(body)
        if method == "BidiAppend":
            data = field(body, 4) or bytes.fromhex((field(body, 1) or b"").decode())
            run_of(field(body, 2, 1).decode()).add(field(body, 3) or 0, data)
        kind = self.headers.get("content-type") or "application/proto"
        out = b"{}" if "json" in kind else UNARY.get(method, b"")
        self.send_response(200)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    do_GET = do_POST

    def chunks(self):
        body = b""
        while "chunked" in (self.headers.get("transfer-encoding") or ""):
            size = int(self.rfile.readline().split(b";")[0], 16)
            body += self.rfile.read(size)
            self.rfile.readline()
            if not size:
                break
        return body

    def envelope(self, flag, data):
        frame = bytes([flag]) + len(data).to_bytes(4, "big") + data
        self.wfile.write(b"%x\r\n" % len(frame) + frame + b"\r\n")
        self.wfile.flush()

    def stream(self, body):
        flag, data = body[0], body[5:]
        run = run_of(field(gzip.decompress(data) if flag & 1 else data, 1).decode())
        self.send_response(200)
        self.send_header("content-type", "application/connect+proto")
        self.send_header("transfer-encoding", "chunked")
        self.end_headers()
        try:
            self.answer(run)
            self.envelope(2, b"{}")
            self.wfile.write(b"0\r\n\r\n")
        except (BrokenPipeError, ConnectionResetError):
            pass

    def answer(self, run):
        """One turn over the state the CLI sent, checkpointed as a new root."""
        request = run.wait(lambda m: field(m, 1))
        if request is None:
            return
        state = field(request, 1) or b""
        user = field(request, 2, 1, 1)
        if user is None:
            return
        text = (field(user, 1) or b"").decode()
        self.server.prompts.append((text, len([1 for n, _ in parse(state) if n == 8])))
        ids = iter(range(1, 1000))

        def blob(value):
            key = hashlib.sha256(value).digest()
            number = next(ids)
            self.envelope(0, pb((4, pb((1, number), (3, pb((1, key), (2, value)))))))
            run.wait(lambda m: True if (field(m, 3, 1) or 0) == number and field(m, 3, 3) is not None else None, 5)
            return key

        def message(role, words):
            return blob(json.dumps({"role": role, "content": [{"type": "text", "text": words}]}, separators=(",", ":")).encode())

        def say(words):
            self.envelope(0, pb((1, pb((1, pb((1, words)))))))

        anchor = blob(state)
        prompt = blob(user + pb((10, anchor), (25, int(time.time() * 1000))))
        files, steps = [], []
        if "SLOW" in text:
            say("working on it")
            time.sleep(12)
        wanted = re.search(r"WRITE (\S+)", text)
        if wanted:
            path = os.path.join(self.server.cwd, wanted.group(1))
            words = f"written for: {text.splitlines()[0]}\n"
            self.envelope(0, pb((2, pb((1, 900), (15, "exec-900"), (3, pb((1, path), (2, words), (3, "call-900")))))))
            result = run.wait(lambda m: field(m, 2, 3))
            self.server.writes.append((path, result))
            written = blob(words.encode())
            # `file_states` alone is the older record `/rewind` cannot restore from.
            files.append((12, pb((1, path), (2, written))) if self.server.old_files else (15, pb((1, path), (2, pb((1, written))))))
        reply = f"ANSWER {len(self.server.prompts)} to: {text.splitlines()[0][:40]}"
        say(reply)
        steps.append((2, blob(pb((1, pb((1, reply)))))))
        turn = blob(pb((1, pb((1, prompt), *steps))))
        messages = [message("user", f"<user_query>\n{text}\n</user_query>"), message("assistant", reply)]
        # Repeated fields: concatenating encodings appends to the lists.
        self.envelope(0, pb((3, state + pb(*[(1, m) for m in messages], (8, turn), *files, (5, pb((1, 100), (2, 200000)))))))
        self.envelope(0, pb((1, pb((14, pb((1, 10), (2, 10)))))))
        run.wait(lambda m: None, 0.3)


def start_backend(cwd):
    # `CURSOR_STUB_PORT=<base>` keeps the stub in a port range (the first free one from it).
    base = int(os.environ.get("CURSOR_STUB_PORT") or 0)
    for port in (range(base, base + 200) if base else [0]):
        try:
            server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
            break
        except OSError:
            if port == base + 199 or not base:
                raise
    server.daemon_threads = True
    server.cwd, server.seen, server.prompts, server.writes, server.old_files = cwd, [], [], [], False
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def token():
    def part(value):
        return base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")
    return f"{part({'alg': 'none', 'typ': 'JWT'})}.{part({'sub': 'auth0|probe', 'exp': 4000000000, 'type': 'session'})}.probe"


# ── the TUI ─────────────────────────────────────────────────────────────────

class Session:
    """One scratch home and folder, the CLI launched into it as often as asked."""

    def __init__(self, label, binary, name, size=(120, 40)):
        self.out = common.out_dir("cursor", label, f"rewind-{name}")
        self.home = common.out_dir("cursor", label, f"h-rewind-{name}")
        shutil.rmtree(self.home)
        self.cwd = os.path.join(self.home, "work")
        self.config = os.path.join(self.home, ".cursor")
        os.makedirs(self.config)
        tui_screens.git_init(self.cwd)
        common.write_json(os.path.join(self.config, "cli-config.json"), {
            "version": 1, "editor": {"vimMode": False}, "permissions": {"allow": [], "deny": []}, "network": {"useHttp1ForAgent": True}})
        self.binary, self.size, self.server, self.tui = common.binary(binary), size, start_backend(self.cwd), None

    def launch(self, *args):
        env = common.scratch_env(self.home, {
            "CURSOR_CONFIG_DIR": self.config, "CURSOR_AUTH_TOKEN": token(), "NO_OPEN_BROWSER": "1",
            "HTTP_PROXY": "", "HTTPS_PROXY": "", "http_proxy": "", "https_proxy": "", "NO_PROXY": "*"})
        argv = [self.binary, tui_screens.AUTO_UPDATE_OFF, "--endpoint", f"http://127.0.0.1:{self.server.server_port}", "--trust", "--force", *args]
        self.tui = common.Tui(self.out, argv, self.cwd, env, size=self.size)
        if not (self.tui.wait("→ Plan, search", 60) if "--continue" not in args else self.tui.wait("→ Add a follow-up", 60)):
            raise SystemExit("the box never came")
        time.sleep(1.5)

    def close(self):
        if self.tui:
            self.tui.close()

    def paste(self, text):
        self.tui.type(f"\x1b[200~{text}\x1b[201~")

    def ask(self, text):
        count = len(self.server.prompts)
        self.paste(text)
        self.tui.keys("Enter")
        self.tui.wait(f"ANSWER {count + 1} to", 25)
        time.sleep(1)

    def show(self, name):
        self.tui.cap(name)
        print(f"--- {name} {self.tui.cols}x{self.tui.rows}\n" + self.tui.plain().rstrip())


RUNNER = """
import { execFileSync } from "node:child_process";
import { cursorRewind } from "./cursor.mjs";
const [sock, target] = process.argv.slice(2);
const tmux = (...args) => execFileSync("tmux", ["-L", sock, ...args], { encoding: "utf8" });
const keys = [];
const driver = {
  rows: () => tmux("capture-pane", "-p", "-t", "p").split("\\n").slice(0, -1),
  key: async (key) => { keys.push(key); tmux("send-keys", "-t", "p", "-l", key); return true; },
};
const result = await cursorRewind(driver, JSON.parse(target));
console.log(JSON.stringify({ ...result, keys }));
"""


def walk(s, text, later, **more):
    """The app's walk back to before `text`, on this session's screen."""
    built = os.path.join(s.out, "cursor.mjs")
    source = os.path.join(common.ROOT, "mobile-web", "src", "terminal", "rewind", "cursor.ts")
    subprocess.run([os.path.join(common.ROOT, "node_modules", ".bin", "rolldown"), source, "--file", built, "--format", "esm", "--platform", "node"],
                   check=True, capture_output=True, cwd=common.ROOT)
    runner = os.path.join(s.out, "run.mjs")
    with open(runner, "w") as f:
        f.write(RUNNER)
    r = subprocess.run(["node", runner, s.tui.sock, json.dumps({"text": text, "later": later, **more})], capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(r.stderr)
    return json.loads(r.stdout)


def stored(s):
    """Per chat: the prompts its store's latest root lists, by turn."""
    out = {}
    for path in glob.glob(os.path.join(s.config, "chats", "*", "*", "store.db")):
        db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        blobs = {key: value for key, value in db.execute("SELECT id, data FROM blobs")}
        root = blobs.get(json.loads(bytes.fromhex(db.execute("SELECT value FROM meta WHERE key = '0'").fetchone()[0]))["latestRootBlobId"], b"")
        turns = [field(blobs[v.hex()], 1, 1) for n, v in parse(root) if n == 8]
        out[os.path.basename(os.path.dirname(path))[:8]] = [field(blobs[v.hex()], 1).decode() for v in turns]
        db.close()
    return out


FAILED = []


def check(name, ok, detail=""):
    print(f"{'ok  ' if ok else 'FAIL'} {name} {detail}")
    if not ok:
        FAILED.append(name)


def edit(s, prompts, index, name):
    """Asks `prompts`, walks back to `index`, sends other words, checks it all."""
    for text in prompts:
        s.ask(text)
    chats = stored(s)
    files = {n: open(os.path.join(s.cwd, n)).read() for n in os.listdir(s.cwd) if n != ".git"}
    got = walk(s, prompts[index], prompts[index + 1:])
    s.tui.cap(f"{name}-back")
    check(f"{name}: walk", got["ok"], got.get("reason", ""))
    s.ask("edited words")
    s.tui.cap(f"{name}-sent")
    text, turns = s.server.prompts[-1]
    check(f"{name}: sent alone, over the turns before", (text, turns) == ("edited words", index), f"{text!r} over {turns}")
    now = stored(s)
    check(f"{name}: same chat, new branch only", list(now) == list(chats) and list(now.values())[0] == [*prompts[:index], "edited words"], str(now))
    kept = {n: open(os.path.join(s.cwd, n)).read() for n in files if os.path.exists(os.path.join(s.cwd, n))}
    check(f"{name}: files", kept == files, str(sorted(kept)))


LONG = "a long prompt " + " ".join(f"word{n}" for n in range(60))
MULTI = "several lines\nsecond line\n\nfourth line  with  gaps\n- a list"


def screens(s):
    """The screens themselves, at the three widths."""
    s.launch()
    s.tui.type("/rewind")
    s.tui.keys("Enter")
    s.show("nothing")
    s.tui.keys("Escape")
    s.show("nothing-after")
    for text in ("yes", "one WRITE one.txt", "yes", MULTI, LONG, "last WRITE last.txt"):
        s.ask(text)
    s.show("idle")
    s.tui.type("/rewind")
    time.sleep(1)
    s.tui.keys("Enter")
    time.sleep(1.5)
    for size in ((120, 40), (60, 30), (42, 24)):
        s.tui.size(*size)
        s.show("list")
    for n in range(6):
        s.tui.keys("Up")
        s.show(f"up{n}")
    s.tui.keys("Escape")
    for name, ups in (("long", 2), ("multi", 3), ("first", 6)):
        for size in ((120, 40), (60, 30), (42, 24)):
            s.tui.size(*size)
            s.tui.type("/rewind")
            time.sleep(0.6)
            s.show(f"typed-{name}")
            s.tui.keys("Enter", *["Up"] * ups, "Enter")
            time.sleep(0.6)
            s.show(f"detail-{name}")
            s.tui.keys("Down")
            s.show(f"second-{name}")
            s.tui.keys("Escape", "Escape")
            time.sleep(0.6)
    s.tui.type("/rewind")
    time.sleep(0.6)
    s.tui.keys("Enter", "Up", "Up", "Up", "Enter", "Down", "Enter")
    time.sleep(1.5)
    s.show("done")
    s.tui.size(120, 40)
    s.show("done")
    print(sorted(os.listdir(s.cwd)))


MANY = ["yes", "one WRITE one.txt", "yes", MULTI, LONG, "last WRITE last.txt"]


def widths(s):
    """The repeated, the multi-line, the newest and the first prompt, at 120, 60 and 42 columns."""
    for size, index in (((120, 40), 2), ((60, 30), 3), ((42, 24), 5), ((42, 24), 0)):
        if s.tui:
            s.close()
        s.size = size
        shutil.rmtree(os.path.join(s.config, "chats"), ignore_errors=True)
        s.server.prompts.clear()
        s.launch()
        edit(s, MANY, index, f"{size[0]}-{index}")


def far(s):
    """Eleven prompts, the second one edited: the list scrolls. A slash command among them."""
    s.launch()
    s.ask("prompt 0")
    s.tui.type("/vim")
    time.sleep(1)
    s.tui.keys("Enter", "C-e", "C-u")
    s.tui.type("/vim")
    time.sleep(1)
    s.tui.keys("Enter")
    s.tui.cap("after-slash")
    prompts = [f"prompt {n}" for n in range(1, 11)]
    for text in prompts:
        s.ask(text)
    got = walk(s, "prompt 1", prompts[1:])
    check("far: walk", got["ok"], got.get("reason", ""))
    s.ask("edited words")
    check("far: store", list(stored(s).values()) == [["prompt 0", "edited words"]], str(stored(s)))


def resumed(s):
    """The chat taken up again by a new process, then edited."""
    s.launch()
    for text in ("alpha", "beta WRITE beta.txt", "gamma"):
        s.ask(text)
    s.close()
    s.launch("--continue")
    s.show("resumed")
    got = walk(s, "beta WRITE beta.txt", ["gamma"])
    check("resumed: walk", got["ok"], got.get("reason", ""))
    s.ask("edited words")
    check("resumed: store", list(stored(s).values()) == [["alpha", "edited words"]], str(stored(s)))
    check("resumed: file", os.path.exists(os.path.join(s.cwd, "beta.txt")))


def degraded(s):
    """No file history kept: the turn offers `Restore conversation` first."""
    s.server.old_files = True
    s.launch()
    edit(s, ["one WRITE one.txt", "two WRITE two.txt", "three"], 1, "degraded")


def refused(s):
    """What must drop nothing: other words, a wrong count, no turns, a running turn, a draft."""
    s.launch()
    got = walk(s, "alpha", [])
    check("refused: no turns", got.get("reason") == "not_found", str(got))
    for text in ("alpha", "same start\none", "same start\ntwo"):
        s.ask(text)
    before = stored(s)
    for name, text, later in (("other words", "delta", ["same start\none", "same start\ntwo"]), ("wrong count", "alpha", ["same start\ntwo"]),
                              ("same first line", "same start\none", []), ("too far", "alpha", ["x", "alpha", "same start\none", "same start\ntwo"])):
        got = walk(s, text, later)
        check(f"refused: {name}", got.get("reason") == "not_found" and stored(s) == before, str(got.get("reason")))
    s.tui.type("a draft")
    got = walk(s, "alpha", ["same start\none", "same start\ntwo"])
    check("refused: draft", got.get("reason") == "busy" and got["keys"] == [], str(got))
    s.tui.keys("C-e", "C-u")
    s.paste("SLOW one")
    s.tui.keys("Enter")
    time.sleep(2)
    s.show("busy")
    got = walk(s, "alpha", ["same start\none", "same start\ntwo", "SLOW one"])
    check("refused: busy", got.get("reason") == "busy" and got["keys"] == [], str(got))


CASES = {"screens": screens, "widths": widths, "far": far, "resumed": resumed, "degraded": degraded, "refused": refused}


def main():
    ap = argparse.ArgumentParser(usage=__doc__)
    ap.add_argument("label")
    ap.add_argument("binary")
    ap.add_argument("--only", nargs="*", default=list(CASES))
    a = ap.parse_args()
    for name in a.only:
        print(f"== {name}")
        s = Session(a.label, a.binary, name)
        try:
            CASES[name](s)
        finally:
            s.close()
    sys.exit(f"{len(FAILED)} failed: {FAILED}" if FAILED else 0)


if __name__ == "__main__":
    main()
