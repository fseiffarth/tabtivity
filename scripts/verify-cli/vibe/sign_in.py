"""Mistral Vibe: the browser sign-in screen, against a stub identity provider.

    python3 scripts/verify-cli/vibe/sign_in.py <label> <vibe-bin> <port>

Runs `vibe --setup` in a scratch home whose Mistral provider points its browser
sign-in URLs at a loopback stub (start, and a poll that stays "pending"), so the
waiting screen draws with no account and nothing leaves the machine (every
other host goes to a closed proxy). `xdg-open` is a fake on PATH that logs the
page Vibe would have opened. It presses `c` (the key the phone presses to get
the link) and prints what Vibe then put on the clipboard (OSC 52), which is
what `mobile-web/src/terminal/signIn.ts` catches. It also presses `d` (3.2.9:
switch to a device code): on a stub provider Vibe offers no device flow and the
screen stays, so that flow is not covered. Frames land in
tmp/verify-cli/vibe/<label>/sign_in/*@<size>.esc at a desktop and a phone size.
The tab variables are unset (common.Tui).
"""
import base64
import json
import os
import re
import shlex
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import common  # noqa: E402

if len(sys.argv) != 4:
    sys.exit(__doc__)
label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
out = common.out_dir("vibe", label, "sign_in")
ISSUER = f"http://127.0.0.1:{port}"


class Idp(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.startswith("/api/vibe/poll"):
            self.send(200, {"status": "pending"})
        else:
            self.send(404, {})

    def do_POST(self):
        self.rfile.read(int(self.headers.get("content-length") or 0))
        if self.path == "/api/vibe/sign-in":
            self.send(200, {"process_id": "stub", "sign_in_url": f"{ISSUER}/vibe/sign-in?process=stub",
                            "poll_url": f"{ISSUER}/api/vibe/poll/stub", "expires_at": "2099-01-01T00:00:00Z"})
        else:
            self.send(404, {})


server = ThreadingHTTPServer(("127.0.0.1", port), Idp)
threading.Thread(target=server.serve_forever, daemon=True).start()


def run():
    home = os.path.join(out, f"h-{int(time.time())}")
    vibe, work, fake = os.path.join(home, ".vibe"), os.path.join(home, "work"), os.path.join(home, "bin")
    for d in (vibe, work, fake):
        os.makedirs(d)
    # The first-run sign-in is the console's own flow, on the Mistral provider's URLs.
    with open(os.path.join(vibe, "config.toml"), "w") as f:
        f.write(f'[[providers]]\nname = "mistral"\napi_base = "{ISSUER}/v1"\napi_key_env_var = "MISTRAL_API_KEY"\n'
                f'backend = "mistral"\nbrowser_auth_base_url = "{ISSUER}"\nbrowser_auth_api_base_url = "{ISSUER}/api"\n')
    opened = os.path.join(home, "opened.txt")
    for name in ("xdg-open", "gio", "wslview", "open"):
        path = os.path.join(fake, name)
        with open(path, "w") as f:
            f.write(f'#!/bin/sh\necho "$@" >> "{opened}"\n')
        os.chmod(path, 0o755)
    closed = "http://127.0.0.1:9"
    env = common.scratch_env(home, {
        "VIBE_HOME": vibe, "VIBE_ENABLE_UPDATE_CHECKS": "false", "PYTHON_KEYRING_BACKEND": "keyring.backends.fail.Keyring",
        "DISPLAY": "", "WAYLAND_DISPLAY": "", "DBUS_SESSION_BUS_ADDRESS": "", "BROWSER": os.path.join(fake, "xdg-open"),
        "HTTP_PROXY": closed, "HTTPS_PROXY": closed, "ALL_PROXY": closed, "NO_PROXY": "127.0.0.1,localhost",
        "PATH": fake + ":/usr/bin:/bin"})
    t = common.Tui(out, [binp, "--setup"], work, env, size=(110, 36), keep=60)
    try:
        raw = os.path.join(home, "pane.raw")
        subprocess.run(t.T + ["pipe-pane", "-t", "p", "-o", f"cat >> {shlex.quote(raw)}"])

        def clipboard():
            """The last OSC 52 write the CLI made, decoded (what the phone catches)."""
            try:
                with open(raw, "rb") as f:
                    hits = re.findall(rb"\x1b\]52;[a-z]*;([A-Za-z0-9+/=]+)", f.read())
            except OSError:
                return ""
            return base64.b64decode(hits[-1]).decode(errors="replace") if hits else ""

        def shot(name):
            t.cap(name)
            print(f"--- {name}")
            print("\n".join(row.rstrip() for row in t.plain().splitlines() if row.strip()))
            print(f"    clipboard: {clipboard()!r}")

        # Onboarding's pages up to the sign-in: each takes Enter.
        for _ in range(12):
            time.sleep(2.5)
            screen = t.plain()
            if "Waiting for" in screen or "EXITED" in screen:
                break
            t.keys("Enter")
        time.sleep(3)
        shot("waiting")
        t.size(42, 24)
        shot("phone")
        t.size(110, 36)
        t.keys("c")
        time.sleep(2)
        shot("after-c")
        t.keys("d")
        time.sleep(4)
        shot("after-d")
        t.keys("c")
        time.sleep(2)
        t.size(42, 24)
        shot("after-d-phone")
        try:
            with open(opened) as f:
                print(f"    opened in a browser: {f.read().strip()[:200]}")
        except OSError:
            print("    opened in a browser: nothing")
    finally:
        t.close()


try:
    run()
finally:
    server.shutdown()
