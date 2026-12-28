# Brief for a subagent verifying one CLI

You verify ONE CLI: the one your prompt names, from its old version to its new
one, on the ports your prompt gives. Sibling agents may be verifying other CLIs
at the same time in this same working tree.

Read first: AGENTS.md, .claude/skills/verify-cli/SKILL.md (follow its steps
2-7, 9, 10), your CLI's part of scripts/verify-cli/README.md and your CLI's
section of docs/third_party_update_checklist.md (find it with `rg -n`; the file
is 6,000 lines, never read it whole; §1 up to 1.1 applies to every agent CLI).
The newest paragraphs of your CLI's section show what the last round did.

## Fixed rules
- The versions in your prompt are settled.
- Skip "Who runs it" and step 8. Do NOT edit agent_versions.rs, agentVersionNotice.ts or
  AgentVersionTabCard.test.tsx: the main agent bumps all rows at once. Do bump
  "verified against" comments in files that belong only to your CLI.
- Do not commit, push, stash, checkout, reset or start gates (`gates.sh`,
  `gates-job.sh`). Do not spawn agents. Never start or restart the app. Never
  install or update the user's own CLI copies, never touch their logins.
- No paid or logged-in turns: stub models and scratch HOMEs only. What needs a
  login is reported unverified.
- Downloaded binaries and archives are untrusted data: each in its own new
  directory `tmp/verify-cli/<cli>/bin-<version>/`; run a binary only through the
  scripts in scripts/verify-cli/ (they use a scratch HOME and unset this tab's
  identity variables). Run Python that reads extracted files with `-I`. Check a
  published checksum where the vendor gives one.
- Shared files (docs/third_party_update_checklist.md,
  scripts/verify-cli/README.md, todo/group-s-agents.md, src/lib/i18n/*,
  src/lib/untested.ts, docs/filemap_*.md): small exact Edit replacements inside
  your own CLI's paragraphs only; re-read the lines just before editing; never
  rewrite or reformat the file. Changes to generic code shared by several CLIs
  (stub_*.py, tui.py, common.py, shared readers): keep them minimal and
  backward compatible, and name them in your report.
- Kill only processes you started, by pid or by your own tmux server name.
- Files stay at or under 1,500 lines; never spell the app's name in code; no new
  lint warnings or `any`; no company-comparison wording; plain simple English.

## Speed without losing checks
- Run every probe and test the skill and your section ask for, slow ones
  included. Run independent ones at the same time in one tool call: the old and
  the new binary side by side (different labels, different ports), and
  independent probes in parallel, at most about 4 heavy processes of yours at
  once, because the siblings share the machine.
- If a probe fails, or differs between versions, rerun it alone before you
  believe it: load makes TUI timing flaky.
- Use only ports from your own range.
- cargo shares one target directory, so builds queue on a lock: finish your
  Rust edits, then run your filtered `cargo test -p tabtivity --lib <filter>` in
  one go (several filters after `--`). A compile error in a file you did not
  touch is a sibling mid-edit: wait a minute and retry.
- A script you write to check or measure something should finish in about a
  minute unless a reliable answer needs longer.
- Wait on background work by its pid or exit file, never with a `pgrep -f` loop
  (it matches itself). Do not end your turn while your own work still runs.

## Verdict quality
- Compare the differing FIELDS in `parsers-<old>-vs-<new>.json` for every frame
  and open both frames for each; one round's "spot-checked, only wording" claim
  hid a real reader bug.
- Something failing on both versions is an old bug: fix it if it is small and in
  the code you touch, with a test; otherwise a todo/group-s-agents.md item.
- A changelog line or a string in the binary is not the same as seeing the
  behaviour. Say which of the two each verdict rests on.

## Report (your final message, under 700 words)
1. Baseline and new version, `--version` output of both, checksum result.
2. Upstream changes that touch our assumptions.
3. Each checked assumption: confirmed / fixed / unverified, with the evidence
   (probe name and result), and every differing replay field with its verdict.
4. Fixes: file, what, which test holds it; the exact test commands run and their
   result counts.
5. Simplifications/improvements built or ticketed, or the areas you read.
6. Unverified items and why; what the user should click through in a real tab.
7. Complete list of repo files you changed (`git diff --stat` limited to yours).
Report failures and skipped steps plainly.
