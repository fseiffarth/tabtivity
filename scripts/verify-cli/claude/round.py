"""Every offline Claude probe on two binaries at once, then their logs compared.

    VERIFY_OUT=<dir outside the repo> python3 scripts/verify-cli/claude/round.py \\
        <old> <old-bin> <new> <new-bin> <first-port> [job-prefix ...]
    VERIFY_OUT=<dir>/frames VERIFY_CLI=claude VERIFY_OLD=<old> VERIFY_NEW=<new> \\
        node_modules/.bin/vitest run --config scripts/verify-cli/parsers/vitest.config.mts

No login, no paid turn. Each case is its own job with its own VERIFY_OUT
(`jobs/<job>/`) and port (about 110 from <first-port>), `VERIFY_JOBS` (14) at a
time, old and new interleaved so load falls on both alike: about four minutes
for both, where one version took twenty in series. Use a fresh VERIFY_OUT per
round, since the probes reuse a label's homes.

`logs/<job>.<version>.log` holds each probe's output, `progress` its exit code;
the captures are copied to `frames/claude/<version>/<job>/` for the frame
replay. The summary masks what changes per run (ids, ports, times, the
version): `same`, `order` (the same lines in another order: subagent hooks
race, `pins.py` lists programs unsorted) or `DIFF`, a lead to open. `doctor`
says "not set" or "unknown" for the install method at random, so that is masked
too. `hooks.sh`, `meta.py`, `esc_early.py` and `send_now.py` need the login and
are not run.
"""
import concurrent.futures
import os
import re
import shutil
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common  # noqa: E402
import repo_trust  # noqa: E402
import resume_open  # noqa: E402
import startup  # noqa: E402
import turn_hooks  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
SUBCOMMANDS = ["agents", "attach", "auth", "auto-mode", "daemon", "doctor", "gateway", "install", "logs", "mcp", "plugin",
               "project", "remote-control", "respawn", "rm", "setup-token", "stop", "update"]
PROMPT = 'STUB:CALL Bash {"command":"python3 -c \\"print(1)\\"","description":"probe"}'
DOCTOR = {"plain": {}, "proxy": {"HTTPS_PROXY": "http://127.0.0.1:1"}, "bedrock": {"CLAUDE_CODE_USE_BEDROCK": "1"}}
LIMIT = 420


def jobs_for(version, binary, ports):
    """(job, version, argv, extra environment) for every probe of one binary."""
    jobs = []

    def probe(job, script, *args, n=1, env=None):
        jobs.append((job, version, [sys.executable, os.path.join(HERE, script), version, binary,
                                    *(str(next(ports)) for _ in range(n)), *args], env or {}))

    def stubbed(job, script, *args, env=None):
        jobs.append((job, version, [sys.executable, os.path.join(HERE, "stubbed.py"), str(next(ports)), script,
                                    version, binary, *args], env or {}))

    for module, short in ((startup, "startup"), (turn_hooks, "turn"), (repo_trust, "trust"), (resume_open, "resume")):
        for case in module.CASES:
            probe(f"{short}-{case}", os.path.basename(module.__file__), case)
    for name in ("attach", "pins", "mcpset", "inject"):
        probe(name, f"{name}.py")
    probe("pins-off", "pins.py", "off")
    probe("otel", "otel.py", n=2)
    stubbed("prompt", "prompt.py", "90", env={"VERIFY_CLAUDE_PROMPT": PROMPT})
    stubbed("model", "model.py")
    stubbed("model-expand", "model.py", "expand", env={"STUB_MODELS": "12"})
    stubbed("chat", "chat_send.py")
    login = ["bash", os.path.join(HERE, "login.sh"), version, binary]
    jobs.append(("login", version, login, {}))
    jobs.append(("login-console", version, [*login, "console"], {}))
    jobs.append(("flags", version, ["bash", os.path.join(common.HERE, "flags.sh"), "claude", version, binary, *SUBCOMMANDS], {}))
    for name, env in DOCTOR.items():
        home = os.path.join(common.OUT, "jobs", f"doctor-{name}", f"h-{version}")
        os.makedirs(home, exist_ok=True)
        jobs.append((f"doctor-{name}", version, [binary, "doctor"],
                     {**common.scratch_env(home), "DISABLE_AUTOUPDATER": "1", **env}))
    return jobs


def run(job):
    name, version, argv, extra = job
    # A run inside a Claude tab must not hand its own settings or key to the probe.
    env = {k: v for k, v in common.clean_environ().items() if not k.startswith(("CLAUDE", "ANTHROPIC"))}
    out = os.path.join(common.OUT, "jobs", name)
    env.update(extra, VERIFY_OUT=out)
    os.makedirs(out, exist_ok=True)
    start = time.time()
    with open(os.path.join(common.OUT, "logs", f"{name}.{version}.log"), "w") as log:
        try:
            code = subprocess.run(argv, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                  cwd=common.ROOT, timeout=LIMIT).returncode
        except subprocess.TimeoutExpired:
            code = "timeout"
    with open(os.path.join(common.OUT, "progress"), "a") as f:
        f.write(f"{name} {version} exit={code} {time.time() - start:.0f}s\n")
    captured = os.path.join(out, "claude", version)
    if os.path.isdir(captured):
        shutil.copytree(captured, os.path.join(common.OUT, "frames", "claude", version, name),
                        symlinks=True, dirs_exist_ok=True)
    return name, version, code


def masked(name, version):
    with open(os.path.join(common.OUT, "logs", f"{name}.{version}.log"), errors="replace") as f:
        # The folder first: one named after a version would mask differently on the two sides.
        text = f.read().replace(common.OUT, "<out>").replace(version, "<version>")
    if name.startswith("login"):
        text = re.sub(r"(authorize|e)\?[\w\n-]+", "<link>", text)  # a fresh token, wrapped by the pane
    text = re.sub(r"(?m)^(Commit: ).*|(?<=install method)(: | is )('?)(not set|unknown)", r"\1<varies>", text)
    for pattern, mask in ((r"sid=\S+", "sid"), (r"[0-9a-f]{8}-[0-9a-f-]{27}", "<id>"), (r"127\.0\.0\.1:\d+", "<host>"),
                          (r"\b\d+(\.\d+)? ?m?s\b", "<time>"), (r"\d+\.\d+", "<n>"), (r"\d{4,}", "<n>")):
        text = re.sub(pattern, mask, text)
    return text.splitlines()


def main():
    if len(sys.argv) < 6:
        sys.exit(__doc__)
    old, old_bin, new, new_bin, port = sys.argv[1:6]
    if os.path.commonpath([common.ROOT, os.path.abspath(common.OUT)]) == common.ROOT:
        sys.exit("set VERIFY_OUT outside the repo: a folder under it draws other trust questions")
    os.makedirs(os.path.join(common.OUT, "logs"), exist_ok=True)
    ports = iter(range(int(port), 65536))
    pairs = zip(jobs_for(old, common.binary(old_bin), ports), jobs_for(new, common.binary(new_bin), ports))
    jobs = [job for pair in pairs for job in pair if job[0].startswith(tuple(sys.argv[6:]) or "")]
    with concurrent.futures.ThreadPoolExecutor(int(os.environ.get("VERIFY_JOBS", "14"))) as pool:
        codes = {(name, version): code for name, version, code in pool.map(run, jobs)}
    for name in dict.fromkeys(job[0] for job in jobs):
        a, b = masked(name, old), masked(name, new)
        verdict = "same" if a == b else "order" if sorted(x.rstrip(",") for x in a) == sorted(x.rstrip(",") for x in b) else "DIFF"
        print(f"{verdict:5} {name} exit={codes[name, old]}/{codes[name, new]}")
        if verdict == "DIFF":
            for sign, lines, other in (("-", a, b), ("+", b, a)):
                for line in [x for x in lines if x not in other][:5]:
                    print(f"      {sign} {line[:220]}")


if __name__ == "__main__":
    main()
