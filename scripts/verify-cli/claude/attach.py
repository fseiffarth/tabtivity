"""Claude: what `UserPromptSubmit` carries for a prompt sent with a picture, offline against a stub.

    python3 scripts/verify-cli/claude/attach.py <label> <claude-bin> <port>
    -> tmp/verify-cli/claude/<label>/attach/img/dump/*.json

No login, no paid turn: a scratch HOME, `stub_anthropic.py` on `<port>`, one `-p` turn in stream-json
input with a text block and a 1x1 PNG, a dumping hook on `SessionStart` and `UserPromptSubmit`.
2.1.348 adds `attachments` (`type`, `media_type`, `file_path` per image) to the `UserPromptSubmit`
payload; earlier builds have no such key. Feed the dumps to `sedcheck.py` / `pscheck.py` (copy them
to `<label>/hooks/dump/`) for whether the session hook's reads still hold with the extra key.
"""
import base64
import glob
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common  # noqa: E402
import turn_hooks  # noqa: E402

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==")


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    base = common.out_dir("claude", label, "attach")
    stub = common.start_stub("stub_anthropic.py", port, os.path.join(base, "stub.jsonl"))
    try:
        out, _home, work, dump, env = turn_hooks.setup(base, "img", port, ["UserPromptSubmit", "SessionStart"])
        msg = {"type": "user", "message": {"role": "user", "content": [
            {"type": "text", "text": "what is this"},
            {"type": "image", "source": {"type": "base64", "media_type": "image/png",
                                         "data": base64.b64encode(PNG).decode()}}]}}
        e = common.clean_environ(env)
        for k in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE"):
            e.pop(k, None)
        r = subprocess.run([binp, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"],
                           cwd=work, env=e, input=json.dumps(msg) + "\n", capture_output=True, text=True, timeout=120)
        print("exit", r.returncode, r.stderr[-300:])
        for f in sorted(glob.glob(os.path.join(dump, "*.json"))):
            d = json.load(open(f))
            print(d["hook_event_name"], sorted(d), json.dumps(d.get("attachments"))[:200])
    finally:
        stub.terminate()


if __name__ == "__main__":
    main()
