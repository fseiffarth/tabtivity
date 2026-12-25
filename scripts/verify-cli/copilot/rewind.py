"""The Chat's way back to an earlier prompt, `mobile-web/src/terminal/rewind/copilot.ts`, run on a real Copilot.

    python3 scripts/verify-cli/copilot/rewind.py <label> <copilot-bin> [port] [120|60|42|compact ...]
    → tmp/verify-cli/copilot/<label>/rewind/{<case>-<step>.json,<case>.events.jsonl,stub-*.jsonl,result.json}

The walk is bundled from its TypeScript (rolldown) and drives the pane over
tmux, so what passes here is the code the app runs. After each walk an edited
prompt goes in with the Chat's own writes, and the prompts in `events.jsonl`,
the model's last request and the file an earlier turn wrote are checked. The
`<step>.json` logs hold every key and every screen in between, for the frames
`src/__tests__/mobile/ChatRewindCopilot.test.ts` replays.

Steps, in one session per case (`120`, `60`, `42`: the pane's columns; `60` in a
folder outside any git repository): a prompt that is not there, a draft in the
box, a running turn (all three must leave the log alone), the newest prompt, one
twelve prompts back behind `/usage` and past the picker's ten rows (40 lines),
a multi-line one, the newer of two with the same words, a resumed session, the
older of the two, the session's first. `compact`: a prompt from before a
`/compact`. Offline: BYOK against stub_openai.py, auto-update off, a fresh home.
"""
import glob
import json
import os
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

DRIVER = r"""
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const job = JSON.parse(readFileSync(process.argv[2], "utf8"));
const { copilotRewind } = await import(job.walk);
const tmux = (...args) => execFileSync("tmux", ["-L", job.sock, "-f", "/dev/null", ...args], { encoding: "utf8" });
const log = [];
const rows = () => {
  const now = tmux("capture-pane", "-p", "-t", "p").replace(/\n$/, "").split("\n");
  if (JSON.stringify(log.at(-1)?.rows) !== JSON.stringify(now)) log.push({ rows: now });
  return now;
};
const key = async (key) => {
  tmux("send-keys", "-t", "p", "-H", ...[...Buffer.from(key)].map((byte) => byte.toString(16).padStart(2, "0")));
  log.push({ key });
  return true;
};
const from = Date.now();
const result = await copilotRewind({ rows, key }, job.target);
rows();
writeFileSync(job.log, JSON.stringify(log));
console.log(JSON.stringify({ ...result, ms: Date.now() - from }));
"""


def raw(t, text):
    subprocess.run(t.T + ["send-keys", "-t", "p", "-H", *[f"{b:02x}" for b in text.encode()]])


class Session:
    def __init__(self, case, size, work=None):
        self.case, self.size = case, size
        self.home = common.out_dir("copilot", label, f"h-rewind-{case}-{int(time.time())}")
        self.work = work or os.path.join(self.home, "work")
        os.makedirs(self.work, exist_ok=True)
        if not work:
            subprocess.run(["git", "init", "-q", self.work], check=False)
        self.made = os.path.join(self.work, "made.txt")
        self.expected = []
        self.t = None

    def start(self, *extra):
        env = common.scratch_env(self.home, {
            "COPILOT_HOME": f"{self.home}/.copilot", "COPILOT_AUTO_UPDATE": "false",
            "COPILOT_PROVIDER_BASE_URL": f"http://127.0.0.1:{port}/v1",
            "COPILOT_PROVIDER_API_KEY": "test", "COPILOT_MODEL": "stub",
        })
        self.t = common.Tui(out, [binp, "--disable-client-telemetry", "--allow-all-tools", *extra], self.work, env, size=self.size)
        t0 = time.time()
        while time.time() - t0 < 60:
            p = self.t.plain()
            if "trust" in p.lower() and "1. Yes" in p:
                self.t.keys("Enter", pause=1)
            elif self.idle():
                break
            time.sleep(0.2)
        time.sleep(2)

    def idle(self):
        rows = [r for r in self.t.plain().splitlines() if r.strip()]
        return bool(rows) and "Interactive" in rows[-1] and any(r.strip() == "❯" for r in rows[-4:])

    def settle(self, secs=40):
        t0 = time.time()
        while time.time() - t0 < secs:
            if self.idle():
                return True
            time.sleep(0.15)
        return False

    def events(self):
        logs = glob.glob(os.path.join(self.home, ".copilot", "session-state", "*", "events.jsonl"))
        assert len(logs) <= 1, f"more than one session: {logs}"
        return [json.loads(line) for path in logs for line in open(path)]

    def prompts(self):
        return [e["data"]["content"] for e in self.events() if e["type"] == "user.message"]

    def send(self, text, record=True):
        """The Chat's writes: Ctrl-A Ctrl-K, one bracketed paste, Enter 200 ms later."""
        self.settle()
        for write, gap in (("\x01\x0b", 0.024), (f"\x1b[200~{text}\x1b[201~", 0.2), ("\r", 0)):
            raw(self.t, write)
            time.sleep(gap)
        if record:
            self.expected.append(text)
            t0 = time.time()
            while time.time() - t0 < 20 and self.prompts()[-1:] != [text]:
                time.sleep(0.1)
        time.sleep(0.6)
        self.settle()

    def walk(self, step, target, later):
        job = os.path.join(out, "job.json")
        common.write_json(job, {"walk": bundle, "sock": self.t.sock, "target": {"text": target, "later": later},
                                "log": os.path.join(out, f"{self.case}-{step}.json")})
        r = subprocess.run(["node", driver, job], capture_output=True, text=True)
        return json.loads(r.stdout) if r.returncode == 0 else {"ok": False, "reason": r.stderr[-600:]}

    def refuse(self, step, want, target, later):
        before = self.prompts()
        got = self.walk(step, target, later)
        check(self.case, step, got, {"reason": got.get("reason") == want, "log kept": self.prompts() == before})

    def edit(self, step, at):
        """Back to before prompt `at`, then the edited one."""
        target, later = self.expected[at], self.expected[at + 1:]
        made = open(self.made).read() if os.path.exists(self.made) else None
        got = self.walk(step, target, later)
        idle = self.idle()
        self.expected = self.expected[:at]
        cut = self.prompts() == self.expected
        self.send(f"edited {step}")
        last = [json.loads(line) for line in open(stub_log)]
        last = [r for r in last if r.get("last_role") == "user"][-1]
        check(self.case, step, got, {
            "ok": got.get("ok") is True, "box empty": idle, "log cut": cut, "new branch only": self.prompts() == self.expected,
            "model": last["prompt"].strip().endswith(f"edited {step}") and not any(p[-60:] in last["user_text"] for p in later if p not in self.expected),
            "file kept": made == (open(self.made).read() if os.path.exists(self.made) else None),
        })


result, failed = {}, []


def check(case, step, got, checks):
    bad = [name for name, ok in checks.items() if not ok]
    result[f"{case} {step}"] = {"walk": got, "failed": bad}
    if bad:
        failed.append(f"{case} {step}")
    print(label, case, step, json.dumps(got), "FAILED: " + ", ".join(bad) if bad else "ok", flush=True)


def run(case):
    if case == "compact":
        s = Session(case, (120, 40))
        s.start()
        try:
            for i in range(3):
                s.send(f"before compaction {i}")
            s.send("/compact", record=False)
            time.sleep(4)
            s.settle()
            s.send("after compaction")
            s.edit("compacted", 1)
        finally:
            s.t.close()
        return
    size = {"120": (120, 40), "60": (60, 30), "42": (42, 24)}[case]
    with tempfile.TemporaryDirectory() as plain:
        s = Session(case, size, plain if case == "60" else None)
        s.start()
        try:
            s.refuse("nothing", "not_found", "never sent", [])
            for text in ["the first prompt", "the same words", f'STUB:CALL create {json.dumps({"path": s.made, "file_text": "made by the agent"})}',
                         "the same words", "first of three lines\nsecond line\n\nfourth line", "\n".join(f"row {i} of a long prompt" for i in range(1, 41))]:
                s.send(text)
            s.send("/usage", record=False)
            for i in range(1, 13):
                s.send(f"filler number {i} with a first line long enough to be cut in the picker, at whatever width it is drawn")
            s.refuse("absent", "not_found", "never sent", s.expected[-3:])
            raw(s.t, "a draft")
            time.sleep(0.5)
            s.refuse("draft", "busy", s.expected[-1], [])
            raw(s.t, "\x15")
            time.sleep(0.5)
            s.send('STUB:CALL bash {"command": "sleep 6", "description": "wait"}', record=False)
            s.expected.append('STUB:CALL bash {"command": "sleep 6", "description": "wait"}')
            s.edit("newest", len(s.expected) - 1)
            raw(s.t, 'STUB:CALL bash {"command": "sleep 6", "description": "wait"}')
            time.sleep(0.4)
            raw(s.t, "\r")
            time.sleep(2)
            s.refuse("running", "busy", s.expected[-1], [])
            time.sleep(6)
            s.settle()
            s.expected = s.prompts()
            s.edit("far", 5)
            s.edit("multiline", 4)
            s.edit("same-newer", 3)
            session = next(e for e in s.events() if e["type"] == "session.start")["data"]["sessionId"]
            s.t.keys("C-c", "C-c")
            time.sleep(3)
            s.t.close()
            s.start("--session-id", session)
            s.edit("same-older", 1)
            check(case, "file", {}, {"kept": os.path.exists(s.made)})
            s.edit("first", 0)
        finally:
            with open(os.path.join(out, f"{case}.events.jsonl"), "w") as f:
                f.writelines(json.dumps(e) + "\n" for e in s.events())
            s.t.close()


args = sys.argv[1:]
if len(args) < 2:
    sys.exit(__doc__)
label, binp = args[0], args[1]
rest = args[2:]
port = int(rest.pop(0)) if rest and rest[0].isdigit() and int(rest[0]) > 1024 else 47490
out = common.out_dir("copilot", label, "rewind")
bundle, driver = os.path.join(out, "walk.mjs"), os.path.join(out, "drive.mjs")
subprocess.run([os.path.join(common.ROOT, "node_modules", ".bin", "rolldown"), "mobile-web/src/terminal/rewind/copilot.ts",
                "--format", "esm", "-o", bundle], cwd=common.ROOT, check=True, stdout=subprocess.DEVNULL)
with open(driver, "w") as f:
    f.write(DRIVER)
stub_log = os.path.join(out, f"stub-{int(time.time())}.jsonl")
stub = common.start_stub("stub_openai.py", port, stub_log)
if stub.poll() is not None:
    sys.exit(f"the stub did not start on port {port}")
try:
    for case in rest or ["120", "60", "42", "compact"]:
        run(case)
finally:
    stub.terminate()
    common.write_json(os.path.join(out, "result.json"), result)
print("failed:", ", ".join(failed) or "none")
sys.exit(1 if failed else 0)
