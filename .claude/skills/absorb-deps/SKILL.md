---
name: absorb-deps
description: Land the green grouped Dependabot PRs on local develop, run the gates, and push.
disable-model-invocation: true
---

Grouped minor/patch Dependabot PRs land on **local develop**, never through a
merge on GitHub: sessions here commit on local develop and push fast-forward
only, so a GitHub-side merge rejects every session's next push. The script
`scripts/dependabot_absorb.py` does the git work (its docstring has the
mechanics; plan and decisions: `docs/pr_automation_plan.md` §2).

1. **List.** `python3 -I scripts/dependabot_absorb.py list` prints one JSON row
   per open Dependabot PR. A *candidate* has `"skip": null` and
   `"state": "green"`. Done when every row is sorted into candidate, not
   grouped (majors, `main`-targeted: left alone), or grouped-but-not-green.
   For a grouped PR whose failing check develop has since fixed (an advisory,
   a flaky OS job), tell the user a `@dependabot rebase` comment on it re-runs
   the checks against today's develop.

2. **Apply** each candidate, oldest first:
   `python3 -I scripts/dependabot_absorb.py apply <number> "<your commit trailer>"`
   (the attribution trailer the session's instructions give). Its JSON line
   says `merged` (a real merge: GitHub marks the PR merged on push),
   `applied` (the branch conflicted; its entries went onto develop's
   lockfiles one by one, and Dependabot closes the PR later) or `skipped`
   with the conflict. A refusal (checks no longer green, uncommitted edits in
   the way) changes nothing. Done when every candidate has a result.

3. **Install** what changed, before the gates read it:
   - `package-lock.json` → `npm ci`. The shared `node_modules` is also what
     the frozen dev build uses, so say in the report that it changed.
   - `Cargo.lock` inside the agent fence → new crates need a writable cargo
     home: seed `.claude/worktrees/cargo-home-deps/registry` with
     `cp -a ~/.cargo/registry/{cache,index}` once, and pass
     `CARGO_HOME=$PWD/.claude/worktrees/cargo-home-deps` to the gates.

4. **Gates.** `scripts/gates-job.sh start`, then `scripts/gates-job.sh wait
   <dir>` until it exits 0 or fails. Done on exit 0. On a failure, stop before
   pushing: report the failing gate, the PR whose versions it names, and the
   unpushed commits, and let the user choose revert or fix.

5. **Push** with the `git_push` tool, its note naming the PR numbers, and poll
   `git_push_status` until it is pushed. Then run `list` again: merged PRs are
   closed by now; applied ones close when Dependabot next runs.

**Report**: per PR its number, title and result (merged, applied, skipped
and why, or not green and which checks), what was installed, the gate
result, and the push.
