"""Whether an `@<picture>` in a prompt reaches the model as a picture.

    python3 scripts/verify-cli/opencode/picture.py <label> <bin> <port> [<config>:<way> ...]
    → tmp/verify-cli/opencode/<label>/picture/<config>-<way>/{after.*,stub.jsonl}

Ways: `at` (`@<path>` in the prompt, as the phone and the Chat send it), `read`
(the model calls its `read` tool on it), `paste` (a bracketed paste of the
absolute path alone, then the words), `pasterel` (the same, relative path),
`app` (the composer's own writes: box reset, the words with their `@` reference
in one paste, the relative path in a second one, Enter 200 ms on; 24 ms apart).
`big` after a way (`app-big`) sends a 12 MB photo-sized picture, `two` two
of them, `mini` runs the mini, `chord` submits with the Chat's Ctrl+X Enter.

Each config is a model entry's extra keys: `none` (OpenCode sends the picture
all the same, 2.5.1), `modalities` and `textonly` (what
`local_drivers::opencode_modalities` writes for a model with and without
vision; `textonly` gets an error line in the picture's place), `attachment`,
`both`. `toolless` is `none` with every tool off, as a Tabby chat has it.
Prints how many pictures the stub was sent and the text
that went with them.
"""
import json
import os
import shutil
import struct
import subprocess
import sys
import time
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oc  # noqa: E402
from oc import common  # noqa: E402



def png(side=64, noise=False):
    """A red square: OpenCode decodes a picture before it sends it, and drops
    the 1x1 one chat_send.py uses ("could not be decoded")."""
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    rows = b"".join(b"\x00" + (os.urandom(3 * side) if noise else b"\xff\x00\x00" * side) for _ in range(side))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", side, side, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


SHOT = os.path.join(f".{common.SLUG}", "inbox", "20261126-100000-shot.png")
IMAGE_IN = {"modalities": {"input": ["text", "image"], "output": ["text"]}}
RESET = "\x05\x15\x7f" * 32 + "\x01\x0b"  # openCodeBoxReset()
TEXT_IN = {"modalities": {"input": ["text"], "output": ["text"]}}
CONFIGS = {"none": {}, "textonly": TEXT_IN, "toolless": {}, "modalities": IMAGE_IN, "attachment": {"attachment": True},
           "both": {**IMAGE_IN, "attachment": True}}

label, binp, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
runs = sys.argv[4:] or [f"{c}:{w}" for c in ("none", "modalities") for w in ("at", "read", "paste")]
for run in runs:
    name, spec = run.split(":")
    way, *opts = spec.split("-")
    slug = f"{name}-{spec}"
    out = common.out_dir("opencode", label, "picture", slug)
    home = common.out_dir("opencode", label, f"h-picture-{slug}")
    work = common.out_dir("opencode", label, f"h-picture-{slug}", "work")
    os.makedirs(os.path.dirname(os.path.join(work, SHOT)), exist_ok=True)
    with open(os.path.join(work, SHOT), "wb") as f:
        f.write(png(2000, noise=True) if "big" in opts else png())
    shutil.copy(os.path.join(work, SHOT), os.path.join(work, SHOT.replace("shot", "two")))
    cfg = oc.stub_config(port)
    cfg["provider"]["ollama"]["models"]["stub"].update(CONFIGS[name])
    if name == "toolless":
        cfg["tools"] = {"*": False}
    env, _live = oc.home_env(home, cfg)
    log = os.path.join(out, "stub.jsonl")
    if os.path.exists(log):
        os.remove(log)
    stub = common.start_stub("stub_openai.py", port, log)
    t = common.Tui(out, [binp, *(["mini", "--model", "ollama/stub"] if "mini" in opts else []), "--standalone"], work, env)
    try:
        t.wait("stub", 30)
        time.sleep(3)
        if way == "at":
            t.type(f"@{SHOT} Say PICMARK")
        elif way == "read":
            t.type(f'PICMARK STUB:CALL read {{"path":"{SHOT}","filePath":"{os.path.join(work, SHOT)}"}}')
        elif way == "app":
            shots = [SHOT, SHOT.replace("shot", "two")] if "two" in opts else [SHOT]
            words = " ".join(f"@{s}" for s in shots) + " Say PICMARK "
            for w, gap in ((RESET, 0.024), (f"\x1b[200~{words}\x1b[201~", 0.024),
                           *((f"\x1b[200~{s}\x1b[201~", 0.2 if s is shots[-1] else 0.024) for s in shots)):
                subprocess.run(t.T + ["send-keys", "-t", "p", "-H", *[f"{b:02x}" for b in w.encode()]])
                time.sleep(gap)
        else:
            path = SHOT if way == "pasterel" else os.path.join(work, SHOT)
            subprocess.run(t.T + ["set-buffer", "-b", "pic", path])
            subprocess.run(t.T + ["paste-buffer", "-p", "-b", "pic", "-t", "p"])
            time.sleep(1)
            t.type(" Say PICMARK")
        if way != "app":
            time.sleep(0.5)
            t.cap("before")
        if "chord" in opts:
            t.keys("C-x")
        t.keys("Enter")
        time.sleep(6)
        t.cap("after")
    finally:
        t.close()
        stub.terminate()
        time.sleep(0.5)
    for r in oc.reqs(log):
        if "PICMARK" in r.get("user_text", "") and "Reply with only the title" not in r["user_text"]:
            print(label, slug, json.dumps({k: r[k] for k in ("images", "user_text", "tool_results")})[:700], flush=True)
