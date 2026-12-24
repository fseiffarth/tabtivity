"""Muse's first-run screens and what a typed prompt meets, offline (`--provider echo`).

Usage: welcome.py <label> <bin> [older-bin]
    → tmp/verify-cli/muse/<label>/welcome/<case>/*.esc

Each case starts a scratch home whose folder is already trusted, sends one
prompt the way the app does (bracketed paste, then Enter) and prints whether it
was submitted, whether a first-run panel was up and what `tui` the settings
hold afterwards:

  fresh     no settings file
  hooked    a settings file holding only what the app writes for its hook
  seeded    `tui.welcome_shown` already true
  answered  a terminal that answers the background-colour query
  argument  the prompt as a command-line argument
  upgraded  (with older-bin) a home the older release has already run in
"""
import json
import os
import shutil
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

if len(sys.argv) not in (3, 4):
    sys.exit(__doc__)
label, binp = sys.argv[1], common.binary(sys.argv[2])
older = common.binary(sys.argv[3]) if len(sys.argv) == 4 else None
PANEL = "Colors for your terminal"
PROMPT = "probe prompt"


def fresh(case):
    out = common.out_dir("muse", label, "welcome", case)
    shutil.rmtree(out)
    home = common.out_dir("muse", label, "welcome", case, "h-home")
    work = os.path.join(home, "work")
    os.makedirs(work)
    cfg = os.path.join(home, ".config", "muse")
    os.makedirs(cfg)
    common.write_json(os.path.join(cfg, "trust.json"),
                      {"schema_version": 1, "projects": {p: {"decision": "trusted"} for p in (work, common.ROOT)}})
    return out, home, work


def settings(home):
    try:
        with open(os.path.join(home, ".config", "muse", "settings.json")) as f:
            return json.load(f)
    except FileNotFoundError:
        return None


def start(out, home, work, exe, args=(), color=False):
    env = common.scratch_env(home, {"MUSE_NO_AUTO_UPDATE": "1"})
    argv = [exe, "--provider", "echo", "--disable-sandbox", *args]
    if not color:
        return common.Tui(out, argv, work, env=env)
    # tmux answers OSC 11 only for a pane whose style names a background, so
    # the CLI starts after the style is set.
    wait = ["bash", "-c", 'sleep 1; exec "$@"', "_", *argv]
    t = common.Tui(out, wait, work, env=env)
    subprocess.run(t.T + ["set-option", "-g", "window-style", "bg=#101010,fg=#e0e0e0"], check=True)
    return t


def paste(t, text):
    subprocess.run(t.T + ["set-buffer", "-b", "p", text], check=True)
    subprocess.run(t.T + ["paste-buffer", "-p", "-b", "p", "-t", "p"], check=True)
    time.sleep(0.6)
    t.keys("Enter")


def run(case, pre=None, args=(), color=False, type_prompt=True):
    out, home, work = fresh(case)
    if pre is not None:
        common.write_json(os.path.join(home, ".config", "muse", "settings.json"), pre)
    if case == "upgraded":
        t = start(out, home, work, older)
        time.sleep(7)
        paste(t, "from the older release")
        time.sleep(5)
        t.cap("older")
        t.close()
        time.sleep(1)
    before = settings(home)
    t = start(out, home, work, binp, args=args, color=color)
    try:
        time.sleep(8)
        t.cap("start")
        panel = PANEL in t.plain()
        if type_prompt:
            paste(t, PROMPT)
        time.sleep(5)
        t.cap("after")
        screen = t.plain()
        print(f"{case}: panel at start={panel} submitted={'echo: ' + PROMPT in screen} panel after={PANEL in screen}")
        print(f"   tui before={None if before is None else before.get('tui')} after={(settings(home) or {}).get('tui')}")
    finally:
        t.close()


run("fresh")
run("hooked", pre={"schema_version": 1, "hooks": {}})
run("seeded", pre={"schema_version": 1, "tui": {"welcome_shown": True}})
run("answered", color=True)
run("argument", args=(PROMPT,), type_prompt=False)
if older:
    run("upgraded")
