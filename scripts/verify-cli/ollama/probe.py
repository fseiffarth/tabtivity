#!/usr/bin/env python3
"""Record what one Ollama build answers the app, and what `ollama launch` runs.

    python probe.py <version> <ollama-binary> <port> <models-dir> [api|launch|window|pi ...]

Starts that binary's own server on 127.0.0.1:<port> with a scratch home and
<models-dir> as its store (never the user's server or store), then writes to
tmp/verify-cli/ollama/<version>/:

  api.txt      one block per request: HTTP status, the headers the app reads,
               every JSON path with its type, and the values that are contracts
               (capabilities, error strings, done reasons)
  launch.txt   argv, environment added and files written by
               `ollama launch <agent> --model <m>`, seen by fake agents on PATH
  window.txt   the window `/api/show` announces for the next load
               (`serving_context_length`) beside the one `/api/ps` then reports
  pi.txt       a turn of a real Pi through `ollama launch pi`, first directly,
               then past a proxy that refuses what the local-models-only lane
               refuses. VERIFY_PI_BIN names the folder with `pi` (`npm install
               --ignore-scripts --prefix <dir> @earendil-works/pi-coding-agent`
               gives `<dir>/node_modules/.bin`). Needs the npm registry.
  serve.log    the server's log
  env.txt      `ollama serve --help`'s variables

Without a part named, `api` and `launch` run. VERIFY_OLLAMA_CONTEXT sets the
server's OLLAMA_CONTEXT_LENGTH; `pi` needs 16384 (at the CPU default of 4096 Pi
has one token left to answer with, and prints nothing).

Compare two versions with `diff`. Missing models are pulled once into the
store (about 1.1 GB for the four). `OLLAMA_NOPRUNE` keeps two servers on one
store from deleting each other's blobs. Runs on the CPU.
"""
import http.client
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import common as c  # noqa: E402

TOOLS, PLAIN, THINK, EMBED = "qwen2.5-coder:1.5b", "gemma3:270m", "qwen3:0.6b", "all-minilm:latest"
AGENTS = ["claude", "codex", "droid", "openclaw", "pi", "cline", "copilot", "opencode"]
VERSIONS = {"codex": "codex-cli 0.173.0", "claude": "2.1.349 (Claude Code)"}
TOOL = {"type": "function", "function": {"name": "get_time", "description": "Current time in a city",
        "parameters": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]}}}

FAKE = r'''
import json, os, sys
name, log = sys.argv[1], sys.argv[2]
args = sys.argv[3:]
if args in (["--version"], ["-v"], ["version"]):
    print(json.loads(os.environ["FAKE_VERSIONS"]).get(name, "9.9.9")); sys.exit(0)
with open(log, "a", encoding="utf-8") as f:
    f.write(json.dumps({"bin": name, "argv": args, "env": dict(os.environ)}) + "\n")
'''


def shape(v, path="", out=None):
    out = set() if out is None else out
    if isinstance(v, dict):
        for k, x in v.items():
            shape(x, f"{path}.{k}", out)
        if not v:
            out.add(f"{path}: {{}}")
    elif isinstance(v, list):
        for x in v:
            shape(x, f"{path}[]", out)
        if not v:
            out.add(f"{path}: []")
    else:
        out.add(f"{path}: {type(v).__name__}")
    return out


def lane(port, upstream):
    """Forward to `upstream` only the routes the app's lane carries; the list of refused ones."""
    policy = pathlib.Path(c.ROOT, "src-tauri/src/services/local_lane/policy.rs").read_text(encoding="utf-8")
    carried = set(re.findall(r'^\s+route\("([^"]+)"', policy, re.M))
    refused = []

    class Handler(BaseHTTPRequestHandler):
        def forward(self):
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            if self.path.split("?")[0] not in carried:
                refused.append(f"{self.command} {self.path}")
                self.send_response(403)
                self.end_headers()
                return
            h = http.client.HTTPConnection("127.0.0.1", upstream, timeout=120)
            h.request(self.command, self.path, body, {"Content-Type": "application/json"})
            r = h.getresponse()
            self.send_response(r.status)
            self.send_header("Content-Type", r.getheader("Content-Type") or "")
            self.end_headers()
            while self.command != "HEAD" and (part := r.read1(65536)):
                self.wfile.write(part)
                self.wfile.flush()

        do_GET = do_POST = do_HEAD = do_DELETE = forward

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return refused


class Probe:
    def __init__(self, version, binary, port, models):
        self.version, self.port = version, int(port)
        self.bin = c.binary(binary)
        self.out = pathlib.Path(c.out_dir("ollama", version))
        self.home = self.out / f"home-{int(time.time())}"
        self.home.mkdir()
        env = c.clean_environ(c.scratch_env(str(self.home)))
        for k in [k for k in env if k.upper().startswith(("OLLAMA_", "ANTHROPIC_", "CLAUDE", "OPENAI_", "CODEX_"))]:
            del env[k]
        env.update(OLLAMA_HOST=f"127.0.0.1:{self.port}", OLLAMA_MODELS=os.path.abspath(models), OLLAMA_NOPRUNE="1")
        if os.environ.get("VERIFY_OLLAMA_CONTEXT"):
            env["OLLAMA_CONTEXT_LENGTH"] = os.environ["VERIFY_OLLAMA_CONTEXT"]
        self.env, self.lines = env, []

    def call(self, title, method, path, body=None, values=(), http10=False):
        h = http.client.HTTPConnection("127.0.0.1", self.port, timeout=300)
        if http10:  # what the app's own client speaks
            h._http_vsn, h._http_vsn_str = 10, "HTTP/1.0"
        h.request(method, path, None if body is None else json.dumps(body), {"Content-Type": "application/json"})
        r = h.getresponse()
        raw = r.read().decode("utf-8", "replace")
        h.close()
        docs = []
        for line in raw.splitlines() if not raw.startswith("{\n") else [raw]:
            line = line.removeprefix("data: ").strip()
            try:
                docs.append(json.loads(line))
            except ValueError:
                if line and line != "[DONE]" and not line.startswith("event:"):
                    docs.append(f"text: {line[:200]}")
        paths = set()
        for d in docs:
            shape(d, "", paths)
        if path == "/api/show" and docs and isinstance(docs[0], dict):
            paths = {p for p in paths if not p.startswith((".tensors", ".model_info.tokenizer"))}
        self.lines += [f"== {title}: {method} {path}", f"HTTP {r.status} {r.getheader('Content-Type')}"]
        self.lines += sorted(paths)
        for v in values:
            self.lines.append(f"  value {v.__name__}: {v(docs)}")
        for d in docs:
            if isinstance(d, str) or (isinstance(d, dict) and d.get("error")):
                self.lines.append(f"  error: {json.dumps(d if isinstance(d, str) else d['error'])}")
        self.lines.append("")
        return docs

    def up(self):
        for _ in range(200):
            try:
                h = http.client.HTTPConnection("127.0.0.1", self.port, timeout=2)
                h.request("GET", "/api/version")
                return json.loads(h.getresponse().read())["version"]
            except OSError:
                time.sleep(0.1)
        sys.exit("the server did not come up")

    def api(self):
        def capabilities(d): return d[0].get("capabilities")
        def context_keys(d): return sorted((k, v) for k, v in (d[0].get("model_info") or {}).items() if k.endswith("context_length"))
        def entry(d): return [{k: m.get(k) for k in ("name", "context_length", "size_vram")} for m in d[0].get("models", [])]
        def expires(d): return [re.sub(r"\d", "9", m.get("expires_at", ""))[:20] for m in d[0].get("models", [])]
        def last(d): return {k: d[-1].get(k) for k in ("status", "done", "done_reason") if isinstance(d[-1], dict)}
        def calls(d): return [x["message"]["tool_calls"][0]["function"] for x in d if isinstance(x, dict) and (x.get("message") or {}).get("tool_calls")]
        def thought(d): return any((x.get("message") or {}).get("thinking") for x in d if isinstance(x, dict))
        opts = {"temperature": 0, "seed": 1, "num_predict": 24, "num_gpu": 0}
        ask = [{"role": "system", "content": "Be brief."}, {"role": "user", "content": "Say hi."}]
        clock = [{"role": "user", "content": "What time is it in Paris? Use the tool."}]

        self.call("version", "GET", "/api/version", http10=True)
        self.call("tags", "GET", "/api/tags", http10=True)
        self.call("nothing loaded", "GET", "/api/ps", http10=True)
        for m in (TOOLS, PLAIN, THINK, EMBED):
            self.call(f"show {m}", "POST", "/api/show", {"model": m}, (capabilities, context_keys), True)
        self.call("show unknown", "POST", "/api/show", {"model": "no-such:1b"})
        self.call("load", "POST", "/api/generate", {"model": TOOLS, "keep_alive": -1, "stream": False, "options": {"num_gpu": 0}}, (last,), True)
        self.call("resident for good", "GET", "/api/ps", None, (entry, expires), True)
        self.call("fill in the middle", "POST", "/api/generate", {"model": TOOLS, "prompt": "def add(a, b):\n", "suffix": "\n\nprint(add(1, 2))", "stream": True, "keep_alive": "5m", "options": opts}, (last,), True)
        self.call("fim on a model without it", "POST", "/api/generate", {"model": PLAIN, "prompt": "a", "suffix": "b", "stream": False, "options": opts})
        self.call("chat", "POST", "/api/chat", {"model": TOOLS, "messages": ask, "stream": True, "options": opts}, (last,), True)
        self.call("chat with a tool", "POST", "/api/chat", {"model": THINK, "think": False, "messages": clock, "tools": [TOOL], "stream": False, "options": {**opts, "num_predict": 80}}, (last, calls), True)
        self.call("tool on a model without tools", "POST", "/api/chat", {"model": PLAIN, "messages": clock, "tools": [TOOL], "stream": False})
        self.call("think on a model without it", "POST", "/api/chat", {"model": TOOLS, "messages": ask, "think": True, "stream": False})
        self.call("think", "POST", "/api/chat", {"model": THINK, "messages": ask, "think": True, "stream": False, "options": opts}, (last, thought))
        self.call("think off", "POST", "/api/chat", {"model": THINK, "messages": ask, "think": False, "stream": False, "options": opts}, (last, thought))
        self.call("json schema", "POST", "/api/chat", {"model": TOOLS, "messages": ask, "stream": False, "options": opts, "format": {"type": "object", "properties": {"a": {"type": "string"}}, "required": ["a"]}}, (last,))
        self.call("embed", "POST", "/api/embed", {"model": EMBED, "input": "hi"})
        self.call("chat on an embedding model", "POST", "/api/chat", {"model": EMBED, "messages": ask, "stream": False})
        self.call("v1 models", "GET", "/v1/models")
        self.call("v1 chat", "POST", "/v1/chat/completions", {"model": TOOLS, "messages": ask, "max_tokens": 16, "stream": True, "stream_options": {"include_usage": True}})
        self.call("v1 tool refused", "POST", "/v1/chat/completions", {"model": PLAIN, "messages": clock, "tools": [TOOL]})
        self.call("v1 effort refused", "POST", "/v1/chat/completions", {"model": TOOLS, "messages": ask, "reasoning_effort": "high", "max_tokens": 8})
        self.call("v1 responses", "POST", "/v1/responses", {"model": TOOLS, "input": "Say hi.", "max_output_tokens": 16, "stream": True})
        self.call("v1 responses effort refused", "POST", "/v1/responses", {"model": TOOLS, "input": "Say hi.", "reasoning": {"effort": "high"}})
        self.call("v1 messages", "POST", "/v1/messages", {"model": TOOLS, "max_tokens": 16, "messages": [{"role": "user", "content": "Say hi."}], "stream": True})
        self.call("v1 count_tokens", "POST", "/v1/messages/count_tokens", {"model": TOOLS, "messages": [{"role": "user", "content": "Say hi."}]})
        self.call("unload", "POST", "/api/generate", {"model": TOOLS, "keep_alive": 0, "stream": False}, (last,), True)
        self.call("pull unknown", "POST", "/api/pull", {"model": "no-such-model-here:1b", "stream": True}, (), True)
        self.call("pull present", "POST", "/api/pull", {"model": EMBED, "stream": True}, (last,), True)
        copy = f"probe-{self.port}:latest"
        self.call("copy", "POST", "/api/copy", {"source": EMBED, "destination": copy})
        self.call("delete", "DELETE", "/api/delete", {"model": copy}, (), True)
        self.call("delete unknown", "DELETE", "/api/delete", {"model": "no-such:1b"}, (), True)
        text = "\n".join(self.lines)
        text = re.sub(r"probe-\d+", "probe-N", text)
        (self.out / "api.txt").write_text(text, encoding="utf-8")

    def launch(self):
        fakes = self.home / "fakes"
        fakes.mkdir()
        (fakes / "fake.py").write_text(FAKE, encoding="utf-8")
        log = self.home / "calls.jsonl"
        py = sys.executable
        for a in AGENTS + ["npm"]:
            if os.name == "nt":
                (fakes / f"{a}.cmd").write_text(f'@"{py}" -I "{fakes / "fake.py"}" {a} "{log}" %*\n')
            else:
                f = fakes / a
                f.write_text(f'#!/bin/sh\nexec "{py}" -I "{fakes / "fake.py"}" {a} "{log}" "$@"\n')
                f.chmod(0o755)
        keep = [os.path.dirname(self.bin)]
        keep += [r"C:\Windows\System32", r"C:\Windows"] if os.name == "nt" else ["/usr/bin", "/bin"]
        rep = []
        for a in AGENTS:
            log.unlink(missing_ok=True)
            home = self.home / f"h-{a}"
            home.mkdir()
            env = dict(self.env, **c.scratch_env(str(home)))
            env.update(PATH=os.pathsep.join([str(fakes)] + keep), FAKE_VERSIONS=json.dumps(VERSIONS), TERM="dumb")
            work = home / "work"
            work.mkdir()
            try:
                r = subprocess.run([self.bin, "launch", a, "--model", THINK], env=env, cwd=work, stdin=subprocess.DEVNULL,
                                   capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60)
                code, said = r.returncode, (r.stdout + r.stderr).strip()
            except subprocess.TimeoutExpired as e:
                code, said = "timeout", str(e.stdout or "")[-600:]
            rep += [f"== launch {a}: exit {code}", said]
            for line in log.read_text(encoding="utf-8").splitlines() if log.exists() else []:
                d = json.loads(line)
                rep.append(f"ran {d['bin']} {json.dumps(d['argv'])}")
                low = {k.upper(): v for k, v in env.items()}
                added = {k: v for k, v in d["env"].items() if low.get(k.upper()) != v and k.upper() not in ("PROMPT", "PATHEXT", "COMSPEC")}
                rep += [f"  env {k}={v}" for k, v in sorted(added.items())]
            for f in sorted(p for p in home.rglob("*") if p.is_file()):
                body = f.read_text(encoding="utf-8", errors="replace")
                rep += [f"file {f.relative_to(home).as_posix()}", body[:6000]]
            rep.append("")
        text = "\n".join(rep)
        for s in (str(self.home), str(self.home).replace("\\", "\\\\"), self.home.as_posix()):
            text = text.replace(s, "<HOME>")
        text = text.replace(f":{self.port}", ":PORT")
        (self.out / "launch.txt").write_text(text, encoding="utf-8")

    def window(self):
        rows = []
        for m in (TOOLS, PLAIN, THINK, EMBED):
            said = self.call("x", "POST", "/api/show", {"model": m})[0].get("serving_context_length")
            body = {"model": m, "options": {"num_gpu": 0}}
            path, body = ("/api/embed", {**body, "input": "x"}) if m == EMBED else ("/api/generate", {**body, "stream": False})
            self.call("x", "POST", path, body)
            got = {x["name"]: x.get("context_length") for x in self.call("x", "GET", "/api/ps")[0]["models"]}
            rows.append(f"{m}: announced {said}, loaded with {got.get(m)}")
        text = f"OLLAMA_CONTEXT_LENGTH={self.env.get('OLLAMA_CONTEXT_LENGTH')}\n" + "\n".join(rows) + "\n"
        (self.out / "window.txt").write_text(text, encoding="utf-8")
        print(text, end="")

    def pi(self):
        node = os.path.dirname(shutil.which("node"))
        system = [r"C:\Windows\System32", r"C:\Windows"] if os.name == "nt" else ["/usr/bin", "/bin"]
        home = self.home / "h-pi-real"
        (home / "work").mkdir(parents=True)
        env = dict(self.env, **c.scratch_env(str(home)))
        env["PATH"] = os.pathsep.join([os.path.abspath(os.environ["VERIFY_PI_BIN"]), os.path.dirname(self.bin), node] + system)
        rep, refused = [], lane(self.port + 1000, self.port)
        for name, port in (("direct", self.port), ("lane", self.port + 1000)):
            env["OLLAMA_HOST"] = f"127.0.0.1:{port}"
            r = subprocess.run([self.bin, "launch", "pi", "--model", THINK, "--", "-p", "Say hi."], env=env, cwd=home / "work",
                               stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=170)
            rep += [f"== {name}: exit {r.returncode}", r.stdout.strip(), r.stderr.strip()[-1500:], ""]
        rep.append(f"refused: {sorted(set(refused))}")
        settings = home / ".pi/agent/settings.json"
        rep.append(settings.read_text(encoding="utf-8") if settings.exists() else "no settings.json")
        rep.append(f"models.json written: {(home / '.pi/agent/models.json').exists()}")
        (self.out / "pi.txt").write_text("\n".join(rep), encoding="utf-8")

    def run(self, parts):
        with open(self.out / "serve.log", "w", encoding="utf-8") as log:
            p = subprocess.Popen([self.bin, "serve"], env=self.env, stdout=log, stderr=log, stdin=subprocess.DEVNULL)
            try:
                got = self.up()
                if p.poll() is not None or got != self.version:
                    sys.exit(f"port {self.port} answers as {got}, not our {self.version}")
                h = subprocess.run([self.bin, "serve", "--help"], env=self.env, capture_output=True, text=True, encoding="utf-8")
                (self.out / "env.txt").write_text(h.stdout + h.stderr, encoding="utf-8")
                have = {m["name"] for m in self.call("x", "GET", "/api/tags")[0]["models"]}
                for m in (TOOLS, PLAIN, THINK, EMBED):
                    if m not in have:
                        print("pull", m, self.call("x", "POST", "/api/pull", {"model": m, "stream": True})[-1], flush=True)
                self.lines = []
                for part in parts or ["api", "launch"]:
                    t = time.time()
                    getattr(self, part)()
                    print(self.version, part, f"{time.time() - t:.0f}s", flush=True)
            finally:
                # The server starts runner children of its own: end the tree we started.
                if os.name == "nt":
                    subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], capture_output=True)
                else:
                    p.terminate()
                p.wait(20)


if __name__ == "__main__":
    if len(sys.argv) < 5:
        sys.exit(__doc__)
    Probe(*sys.argv[1:5]).run(sys.argv[5:])
