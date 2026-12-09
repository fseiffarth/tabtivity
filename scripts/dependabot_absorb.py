#!/usr/bin/env python3
"""Pull green grouped Dependabot PRs into the local develop branch.

Agent sessions commit on local develop and push fast-forward only, so a merge
GitHub makes would reject every session's next push. This script lands a PR
locally instead (docs/pr_automation_plan.md §2); the push goes through the
normal push path afterwards.

  dependabot_absorb.py list             candidates and their check state
  dependabot_absorb.py apply <number>   land one PR onto local develop

Only grouped minor/patch PRs (head ref dependabot/<ecosystem>/develop/<group>-<hash>,
group cargo, npm or actions) whose every check run on the head commit passed
are taken. Majors, ignored dependencies and PRs against main never are.

apply first tries a real merge (`git merge-tree`): GitHub then marks the PR
merged. When the PR's branch conflicts with develop, its lockfile entries are
applied onto develop's lockfiles one entry at a time, and every other file it
changed is merged as text; Dependabot closes the PR once develop has its
versions. A conflict inside one entry, or in a text file, skips the PR.

The commit is built in a private index, checked by the pre-commit hook, and
moved onto develop with a compare-and-swap; the working tree then follows for
the paths it changed, keeping any other session's uncommitted edits there.
Reads use GitHub's public API, so a private repository needs the PR tools of
docs/git_lane_pr_plan.md instead.
"""

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.request

GROUPED = re.compile(r"^dependabot/(cargo|npm_and_yarn|github_actions)/develop/(cargo|npm|actions)-[0-9a-f]+$")
PASSED = {"success", "neutral", "skipped"}
API = "https://api.github.com"


class Conflict(Exception):
    """One entry or line changed both on develop and in the PR."""


def git(*args, env=None, check=True, data=None):
    run = subprocess.run(["git", *args], capture_output=True, input=data, env={**os.environ, **(env or {})})
    if check and run.returncode != 0:
        raise SystemExit(f"git {' '.join(args)} failed: {run.stderr.decode(errors='replace').strip()}")
    return run


def out(*args, **kw):
    return git(*args, **kw).stdout.decode().strip()


def repo_slug():
    url = out("remote", "get-url", "origin")
    found = re.match(r"^(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)([\w.-]+)/([\w.-]+?)(?:\.git)?/?$", url)
    if not found:
        raise SystemExit("origin is not a github.com repository")
    return f"{found.group(1)}/{found.group(2)}"


def api(path):
    request = urllib.request.Request(API + path, headers={"Accept": "application/vnd.github+json", "User-Agent": "dependabot-absorb"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def checks_state(slug, sha):
    runs = api(f"/repos/{slug}/commits/{sha}/check-runs?per_page=100")["check_runs"]
    if not runs:
        return "no checks"
    if any(r["status"] != "completed" for r in runs):
        return "running"
    failed = sorted({r["name"] for r in runs if r["conclusion"] not in PASSED})
    return "failed: " + ", ".join(failed) if failed else "green"


def candidates(slug):
    rows = []
    for pr in api(f"/repos/{slug}/pulls?state=open&per_page=100"):
        if pr["user"]["login"] != "dependabot[bot]":
            continue
        head, base = pr["head"]["ref"], pr["base"]["ref"]
        if base != "develop":
            why = f"targets {base}"
        elif not GROUPED.match(head) or pr["head"]["repo"]["full_name"] != slug:
            why = "not a grouped minor/patch update"
        else:
            why = None
        state = checks_state(slug, pr["head"]["sha"]) if why is None else "-"
        rows.append({"number": pr["number"], "title": pr["title"], "head": head, "sha": pr["head"]["sha"],
                     "created": pr["created_at"][:10], "state": state, "skip": why})
    return sorted(rows, key=lambda r: r["number"])


# ---- entry-level three-way merges -------------------------------------------

def merge_entries(base, ours, theirs):
    """Three-way merge of ordered {key: value} maps: theirs' changes onto ours.
    Keys theirs added go after the nearest key that precedes them in theirs."""
    result = dict(ours)
    for key in set(base) | set(theirs):
        b, t, o = base.get(key), theirs.get(key), ours.get(key)
        if b == t:
            continue
        if o == t:
            continue
        if o != b:
            raise Conflict(key)
        if t is None:
            del result[key]
        else:
            result[key] = t
    order = list(k for k in ours if k in result)
    placed = set(order)
    for index, key in enumerate(theirs):
        if key in placed or key not in result:
            continue
        before = next((k for k in reversed(list(theirs)[:index]) if k in placed), None)
        order.insert(order.index(before) + 1 if before is not None else 0, key)
        placed.add(key)
    return {k: result[k] for k in order}


def semver_line(version):
    """The semver-compatible series of a version: 1.4.2 → "1", 0.9.5 → "0.9",
    0.0.3 → "0.0.3". Cargo never resolves two versions of one crate from one
    series, so (name, source, series) names an entry across a minor/patch bump."""
    parts = re.split(r"[.+-]", version)
    if parts[0] != "0":
        return parts[0]
    if len(parts) > 1 and parts[1] != "0":
        return ".".join(parts[:2])
    return version


def cargo_lock_entries(text):
    head, *blocks = text.split("\n[[package]]\n")
    def key(block):
        fields = dict(re.findall(r'^(name|version|source) = "(.*)"$', block, re.M))
        return (fields.get("name"), fields.get("source", ""), semver_line(fields.get("version", "")))
    entries = {}
    for block in blocks:
        entries[key(block)] = block
    return head, entries


def merge_cargo_lock(base, ours, theirs):
    head_o, o = cargo_lock_entries(ours)
    head_b, b = cargo_lock_entries(base)
    head_t, t = cargo_lock_entries(theirs)
    if head_t != head_b and head_t != head_o:
        if head_o != head_b:
            raise Conflict("Cargo.lock header")
        head_o = head_t
    merged = merge_entries(b, o, t)
    return "\n[[package]]\n".join([head_o, *merged.values()])


def merge_package_lock(base, ours, theirs):
    b, o, t = json.loads(base), json.loads(ours), json.loads(theirs)
    packages = merge_entries(b.get("packages", {}), o.get("packages", {}), t.get("packages", {}))
    top = merge_entries({k: v for k, v in b.items() if k != "packages"}, {k: v for k, v in o.items() if k != "packages"},
                        {k: v for k, v in t.items() if k != "packages"})
    result = {}
    for key in o:
        if key == "packages":
            result["packages"] = packages
        elif key in top:
            result[key] = top[key]
    for key, value in top.items():
        result.setdefault(key, value)
    return json.dumps(result, indent=2, ensure_ascii=False) + "\n"


def merge_text(base, ours, theirs):
    with tempfile.TemporaryDirectory() as tmp:
        paths = []
        for name, text in (("ours", ours), ("base", base), ("theirs", theirs)):
            path = Path(tmp) / name
            path.write_bytes(text)
            paths.append(str(path))
        run = git("merge-file", "-p", *paths, check=False)
        if run.returncode != 0:
            raise Conflict("text")
        return run.stdout


# ---- landing ----------------------------------------------------------------

def blob(rev, path):
    run = git("cat-file", "blob", f"{rev}:{path}", check=False)
    return run.stdout if run.returncode == 0 else None


def mode_of(rev, path):
    line = out("ls-tree", rev, "--", path)
    return line.split()[0] if line else "100644"


def redo(base, ours, theirs):
    """develop's tree with the PR's changes applied entry by entry: {path: bytes or None}."""
    changed = out("diff", "--name-only", base, theirs).splitlines()
    files = {}
    for path in changed:
        b, o, t = blob(base, path), blob(ours, path), blob(theirs, path)
        if t is None:
            if o not in (None, b):
                raise Conflict(path)
            files[path] = None
            continue
        if o is None or b is None:
            if o not in (None, t):
                raise Conflict(path)
            files[path] = t
            continue
        name = Path(path).name
        try:
            if name == "Cargo.lock":
                files[path] = merge_cargo_lock(b.decode(), o.decode(), t.decode()).encode()
            elif name == "package-lock.json":
                files[path] = merge_package_lock(b.decode(), o.decode(), t.decode()).encode()
            else:
                files[path] = merge_text(b, o, t)
        except Conflict as conflict:
            raise Conflict(f"{path}: {conflict}") from None
    return files


def apply(slug, number, suffix):
    if out("symbolic-ref", "--short", "HEAD") != "develop":
        raise SystemExit("check out develop first")
    pr = api(f"/repos/{slug}/pulls/{number}")
    head = pr["head"]["ref"]
    if pr["state"] != "open" or pr["user"]["login"] != "dependabot[bot]" or pr["base"]["ref"] != "develop" or not GROUPED.match(head):
        raise SystemExit(f"#{number} is not an open grouped Dependabot PR against develop")
    state = checks_state(slug, pr["head"]["sha"])
    if state != "green":
        raise SystemExit(f"#{number}: checks are {state}")
    git("fetch", "-q", "origin", f"refs/heads/{head}")
    theirs = out("rev-parse", "FETCH_HEAD")
    if theirs != pr["head"]["sha"]:
        raise SystemExit(f"#{number}: the branch moved while reading it; run again")
    ours = out("rev-parse", "HEAD")
    title = pr["title"]
    trailer = f"\n\n{suffix}" if suffix else ""
    merged = git("merge-tree", "--write-tree", ours, theirs, check=False)
    with tempfile.TemporaryDirectory() as tmp:
        index = {"GIT_INDEX_FILE": str(Path(tmp) / "index")}
        if merged.returncode == 0:
            tree = merged.stdout.decode().split()[0]
            git("read-tree", tree, env=index)
            message = f"Merge Dependabot #{number}: {title}{trailer}"
            parents = ["-p", ours, "-p", theirs]
            how = "merged"
        else:
            base = out("merge-base", ours, theirs)
            try:
                files = redo(base, ours, theirs)
            except Conflict as conflict:
                print(json.dumps({"number": number, "result": "skipped", "reason": f"conflict in {conflict}"}))
                return 1
            git("read-tree", ours, env=index)
            for path, data in files.items():
                if data is None:
                    git("update-index", "--force-remove", "--", path, env=index)
                else:
                    sha = out("hash-object", "-w", "--stdin", data=data)
                    git("update-index", "--add", "--cacheinfo", f"{mode_of(theirs, path)},{sha},{path}", env=index)
            tree = out("write-tree", env=index)
            message = (f"chore(deps): apply Dependabot #{number}: {title}\n\n"
                       "The PR's branch conflicts with develop, so its lockfile entries were applied\n"
                       "onto develop's one by one; Dependabot closes it once develop has them." + trailer)
            parents = ["-p", ours]
            how = "applied"
        hook = git("hook", "run", "--ignore-missing", "pre-commit", env=index, check=False)
        if hook.returncode != 0:
            raise SystemExit(f"#{number}: the pre-commit hook refused it:\n{hook.stdout.decode()}{hook.stderr.decode()}")
    new = out("commit-tree", tree, *parents, "-m", message)
    paths = out("diff", "--name-only", ours, new).splitlines()
    # Every working-tree merge is computed before the ref moves.
    writes = {}
    for path in paths:
        target = blob(new, path)
        disk = Path(path)
        current = disk.read_bytes() if disk.is_file() else None
        if current == blob(ours, path):
            writes[path] = target
        elif current != target:
            try:
                writes[path] = merge_text(blob(ours, path) or b"", current or b"", target or b"")
            except Conflict:
                raise SystemExit(f"#{number}: {path} has uncommitted edits that conflict with the PR; nothing was changed")
    git("update-ref", "refs/heads/develop", new, ours)
    for path, data in writes.items():
        disk = Path(path)
        if data is None:
            disk.unlink(missing_ok=True)
        else:
            disk.parent.mkdir(parents=True, exist_ok=True)
            disk.write_bytes(data)
    for _ in range(5):
        if git("reset", "-q", new, "--", *paths, check=False).returncode == 0:
            break
    else:
        print(f"warning: could not reset the shared index for {paths}; run: git reset -q {new} -- <paths>", file=sys.stderr)
    git("hook", "run", "--ignore-missing", "post-commit", check=False)
    print(json.dumps({"number": number, "result": how, "commit": new, "paths": paths}))
    return 0


def main():
    args = sys.argv[1:]
    os.chdir(out("rev-parse", "--show-toplevel"))
    slug = repo_slug()
    if args[:1] == ["list"] and len(args) == 1:
        for row in candidates(slug):
            print(json.dumps(row))
        return 0
    if args[:1] == ["apply"] and len(args) in (2, 3) and args[1].isdigit():
        return apply(slug, int(args[1]), args[2] if len(args) == 3 else "")
    raise SystemExit(__doc__)


if __name__ == "__main__":
    sys.exit(main())
