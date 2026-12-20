"""Claude: the folder-trust question of a trusted folder inside a git repository, offline.

    python3 scripts/verify-cli/claude/repo_trust.py <label> <claude-bin> <port> [case ...]
    -> tmp/verify-cli/claude/<label>/repo_trust/<case>/first@<size>.esc

No login, no paid turn: a scratch HOME (outside the repo) with an `apiKeyHelper`, `stub_anthropic.py`
on `<port>`. The folder Claude starts in is marked trusted in `.claude.json` (what
`services::agent_home` writes for a tab's folder); its repository is not. Cases (default: all):

  plain      the folder is the repository's root (a project that is its own repo): no question expected
  sub        a subfolder of a repository with only a CLAUDE.md
  sub_perms  a subfolder of a repository whose `.claude/settings.local.json` pre-approves a tool
  sub_hooks  a subfolder of a repository whose `.claude/settings.json` sets a hook
  sub_skills a subfolder of a repository with a skill in `.claude/skills`
  sub_all    skills, tool pre-approvals and `enableAllProjectMcpServers` in the repository's
             `.claude/settings.local.json` together (this repository's own shape)
  home       the scratch HOME is itself the git repository (a dotfiles repo) and the folder is
             a subfolder of it (2.1.352's `git status` approval names a command that trusts it)

2.1.347 asks the repository question with `No, continue without trusting the repository` as the
default row. 2.1.348 asks with `No, exit` where the repository's settings pre-approve tools, so a bare
Enter (the tab's `/rename`) ends the tab. The probe never answers: it waits, then saves the frame
and what Claude printed last (`EXITED`), and the line it found highlighted in `result.txt`.
`VERIFY_REPO_CALL='STUB:CALL Bash {"command":"git status","description":"probe"}'` types that line into a
case that came up with no question and saves the next screen as the `call` frame (`call dialog:` in `result.txt`).
`VERIFY_REPO_MODE=default` starts Claude with that `--permission-mode` (the scratch home otherwise opens in auto mode).
"""
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

CASES = ["plain", "sub", "sub_perms", "sub_hooks", "sub_skills", "sub_all", "home"]


def git_init(path):
    subprocess.run(["git", "init", "-q", path], check=True, stdin=subprocess.DEVNULL)


def run_case(case, label, binp, port):
    out = common.out_dir("claude", label, "repo_trust", case)
    home = os.path.join(out, "home")
    repo = home if case == "home" else os.path.join(out, "repo")
    work = repo if case == "plain" else os.path.join(repo, "sub")
    os.makedirs(os.path.join(home, ".claude"), exist_ok=True)
    os.makedirs(work, exist_ok=True)
    if not os.path.isdir(os.path.join(repo, ".git")):
        git_init(repo)
    with open(os.path.join(repo, "CLAUDE.md"), "w") as f:
        f.write("probe repository\n")
    claude_dir = os.path.join(repo, ".claude")
    if case in ("sub_perms", "sub_all"):
        os.makedirs(claude_dir, exist_ok=True)
        local = {"permissions": {"allow": ["Bash(git *)"]}}
        if case == "sub_all":
            local["enableAllProjectMcpServers"] = True
        common.write_json(os.path.join(claude_dir, "settings.local.json"), local)
    if case == "sub_hooks":
        os.makedirs(claude_dir, exist_ok=True)
        common.write_json(os.path.join(claude_dir, "settings.json"),
                          {"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "true"}]}]}})
    if case in ("sub_skills", "sub_all"):
        os.makedirs(os.path.join(claude_dir, "skills", "probe"), exist_ok=True)
        with open(os.path.join(claude_dir, "skills", "probe", "SKILL.md"), "w") as f:
            f.write("---\nname: probe\ndescription: probe skill\n---\nDo nothing.\n")
    common.write_json(os.path.join(home, ".claude", "settings.json"), {"apiKeyHelper": "echo sk-ant-stub-key"})
    common.write_json(os.path.join(home, ".claude.json"), {
        "hasCompletedOnboarding": True, "theme": "dark", "numStartups": 5,
        "projects": {work: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}}})
    env = common.clean_environ(common.scratch_env(home, {
        "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{port}",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        "DISABLE_AUTOUPDATER": "1",
        "CLAUDE_CODE_MAX_RETRIES": "0",
    }))
    for k in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE"):
        env.pop(k, None)
    mode = os.environ.get("VERIFY_REPO_MODE")
    t = common.Tui(out, [binp, "--model", "claude-stub", *(["--permission-mode", mode] if mode else [])], work, env, size=(110, 36))
    try:
        time.sleep(12)
        t.cap("first")
        plain = t.plain()
        lines = [ln.strip() for ln in plain.splitlines()]
        marked = [ln for ln in lines if ln.startswith("❯ ")]
        asks = "Yes, I trust this folder" in plain or "Trust this repository?" in plain  # 2.1.353 words the question so
        with open(os.path.join(out, "result.txt"), "w") as f:
            f.write(f"question: {asks}\nhighlighted: {marked}\n")
        print(case, "question" if asks else "no question", marked)
        call = os.environ.get("VERIFY_REPO_CALL")
        if call and not asks:
            # A tool call the stub makes in that folder (2.1.349 changed `git status`, `diff` and `log` to
            # ask first, auto mode aside): does a dialog come?
            t.type(call)
            t.keys("Enter")
            time.sleep(8)
            t.cap("call")
            dialog = "Do you want to proceed" in t.plain()
            with open(os.path.join(out, "result.txt"), "a") as f:
                f.write(f"call dialog: {dialog}\n")
            print(case, "call dialog" if dialog else "call ran without a dialog")
            t.keys("Escape")
    finally:
        t.close()


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
    stub = common.start_stub("stub_anthropic.py", port, os.path.join(common.out_dir("claude", label, "repo_trust"), "stub.jsonl"))
    try:
        for case in sys.argv[4:] or CASES:
            run_case(case, label, binp, port)
    finally:
        stub.terminate()


if __name__ == "__main__":
    main()
