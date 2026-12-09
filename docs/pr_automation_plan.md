# PR automation: Dependabot PRs, CodeQL reviews, stale PRs, a Dependabot reader

Status: implemented 2026-12-08, not live-tested (see "As built" at the end). Builds on
the agent git lane (`docs/context/git_push_mcp.md`, `services::mcp::git_push_mcp`,
CI reads in `services::git::git_ci`) and on the PR tools planned in
`docs/git_lane_pr_plan.md` (not built yet). Verify line references against the
code before relying on them.

## Why

- Dependabot PRs are not merged: of the last 20 closed, 2 were merged and 18
  closed unmerged, the bumps done by hand instead. On 2026-12-08 twelve PRs are
  open: the green grouped minor/patch ones (#97 cargo, #86 npm, #77 actions,
  open since 11-16), one already on the ignore list (#75 `rand` 0.9), a
  security update against `main` (#95) and six majors nobody has decided
  (#31 md-5, #35 react-dom, #70 jsdom, #71 eslint 10, #73 getrandom, #74 cfb).
- About 30 of the 60 open code-scanning alerts were reviewed false positives
  that came back: a review in `.github/codeql/reviewed.json` hashes the whole
  file (`scripts/codeql_reviewed.py`), so any edit expires it. 14 files have
  expired entries.
- Agents cannot read Dependabot alerts: `ci_security_alerts` reads only code
  scanning. The user's token now has **Dependabot alerts: Read** (2026-12-08).

## Decisions (user, 2026-12-08)

1. Green Dependabot PRs are pulled into **local** `develop` and pushed through
   `git_push`, not auto-merged on GitHub: agent sessions commit on local
   develop and push fast-forward only, so a GitHub-side merge would reject
   every session's next push until it pulls.
2. All three extras are wanted: narrower CodeQL reviews, stale-PR cleanup, a
   Dependabot read tool.
3. §3: window reviews only in test code and for hard-coded-value alerts; real
   code keeps the whole-file hash.
4. §2: on a merge conflict, redo the update on develop (only the bumped
   lockfile entries); Dependabot then closes the PR.
5. §4: the weekly job comments only; it never closes a PR.

## 1. `ci_dependabot_alerts` (build first: small, and the rest uses it)

- `git_ci.rs`: `dependabot_alerts(target, project, limit)` →
  `GET /repos/{o}/{r}/dependabot/alerts?state=open&per_page={limit}` (1..100,
  default 30). Row: number, severity, package ecosystem + name, manifest path,
  scope (runtime/development), vulnerable range, first patched version,
  GHSA/CVE id, summary (`short`: one line, strip_invisible, redacted), url.
  GitHub scans only the default branch; say so in the tool description, so an
  agent compares against develop's lockfiles before calling anything open.
- `git_push_mcp.rs`: add to `tool_names()`, the schema list, the CI dispatch
  arms (shares the 60/h CI budget and the `ci_target` repo check) and the
  `INSTRUCTIONS` sentence naming the CI reads; extend the test that walks every
  tool (`("ci_security_alerts", json!({}))` list).
- 403 → `not_available` naming "Dependabot alerts: Read-only" (classic:
  `security_events`, or `repo` for a private repo). Add that row to
  `src/components/common/GitTokenScopes.tsx` (fine-grained and classic lists),
  i18n keys in `en.ts`.
- Tests: a fixture alert JSON → row shape; 403 → category; redaction of a
  token-shaped string in a summary. Update `docs/context/git_push_mcp.md`.
- Later, same shape, only if wanted: secret-scanning alerts.

## 2. Pull green Dependabot PRs into local develop

A project skill (`.claude/skills/absorb-deps/`, user-invoked only) driving a
script `scripts/dependabot-absorb.sh` (brand names via `scripts/lib/brand.sh`).

Selection: open PRs with base `develop`, author `dependabot[bot]`, head ref of a
grouped minor/patch update (`dependabot/{cargo,npm_and_yarn,github_actions}/develop/<group>-*`,
group in `cargo`, `npm`, `actions`), and every check run on the head SHA
successful (ci-cd, security, CodeQL). Majors, ignored dependencies and PRs
against `main` are never taken. Source: the public REST API (works without a
token on this public repo); once `pr_list`/`pr_view` from the PR-lane plan
exist, use them (needed for a private repo).

Per PR, oldest first:
1. `git fetch origin <head ref>`; `git merge --no-ff` into local develop.
   GitHub marks the PR merged once its head commit is in develop.
2. If it conflicts (usually a lockfile, since the PR is based on an older
   develop): abort, and redo the update on develop instead: `cargo update -p`
   for each crate the PR moved (to the PR's versions), or the npm equivalent.
   Splice only the moved entries into HEAD's lockfile, as on 2026-12-07:
   cargo's re-resolution otherwise re-points unrelated `windows-sys`/`syn`
   references, and every npm version churns unrelated `package-lock` fields
   (memory: dep bumps in the fence). Dependabot then closes the PR itself as
   no longer needed.
3. In the fence, new crates need a scratch `CARGO_HOME` seeded from
   `~/.cargo/registry` (read-only there); pass it to the gates.
4. `scripts/gates-job.sh start` once after all PRs, `wait` on it; a failure
   drops that PR's commit (reset to the commit before it) and reports it.
5. Push with `git_push`, which brings the usual privacy check and version bump.

Reports: each PR taken (merged or redone), each skipped with its reason.

## 3. Narrower CodeQL reviews

Today an entry matches rule + path + line + exact source line + SHA-256 of the
whole file. Proposed: an entry may instead carry `context_sha256`, the hash of
the flagged line and the 10 lines on each side (trailing whitespace stripped),
and no fixed line: it matches a result whose line has the recorded `source` and
whose window hashes the same. Edits elsewhere in the file and line shifts then
keep the review; any change near the sink expires it.

The risk is a change outside the window that alters what flows into the
sink (memory: alert #220 hid a real raw-id join). So (decision 3): window
entries only in test code (`tests.rs`, `*_tests.rs`, `__tests__/`, or inside a
`#[cfg(test)] mod tests` block) and for `rust/hard-coded-cryptographic-value`;
everything else keeps the whole-file hash.

Also:
- `scripts/codeql_reviewed.py --expiring <base>`: lists entries whose file the
  diff touches; the security workflow prints them as warning annotations on PRs.
- `--refresh <path>`: re-hash the entries of one file after a person re-checked
  it. Never run automatically.
- Clear today's test-code alerts in code where cheap (static assert messages,
  renamed bindings, memory: CodeQL triage handoff), so they stay closed without
  an entry; review the 9 gateway `rust/unsafe-deserialization` alerts as false
  positives (typed `serde_json`, 64 KiB body cap; the stack-overflow risk was
  RUSTSEC-2026-0650, fixed by `serde_json` 1.0.157).
- Unit tests in `scripts/test_codeql_reviewed.py` (window match, line shift,
  edit inside the window expires, window entry refused outside test code).

## 4. Stale PR cleanup

- Once, by the user or `pr_comment` when it exists: comment `@dependabot close`
  on #75 (ignored). #95 needs nothing: Dependabot closes it after the release
  merge puts cross-spawn 7.1.2 on `main`. For each major (#31, #35, #70, #71,
  #73, #74) the user picks merge-by-hand or `@dependabot ignore this major
  version`.
- Weekly workflow `.github/workflows/pr-hygiene.yml` (cron Monday, after
  Dependabot runs): for open Dependabot PRs older than 30 days that are not
  grouped minor/patch, add one comment asking for a decision (once per PR,
  found by a marker in the comment). `permissions: pull-requests: write` only,
  `gh` from the runner rather than a third-party action, actions pinned by SHA,
  zizmor clean. Never closes anything by itself.

## Build order and commits

1. `ci_dependabot_alerts` (+ token-scope row, context doc).
2. CodeQL: window entries + `--expiring`/`--refresh` + tests; then the code fixes
   and gateway reviews for the open alerts.
3. Absorb script + skill; first run on #97/#86/#77.
4. `pr-hygiene.yml`; the one-time cleanup.

## Open questions

None; the 2026-12-08 decisions above settle §2–§4.

## As built (2026-12-08)

- §1 as planned. The token guide lists both alert permissions for
  fine-grained tokens only: a classic token's `repo` already covers them.
- §2: `scripts/dependabot_absorb.py` + `.claude/skills/absorb-deps/`. The
  conflict fallback merges `Cargo.lock` entries keyed by name, source and
  semver series (so a minor/patch bump is one entry), `package-lock.json`
  entries by path, other files as text. On the day it was built none of the
  three grouped PRs was green: their `dependencies` and `test-macos` checks
  ran against an older develop (the serde_json advisory and the macOS `NoGit`
  failure, both fixed since); a `@dependabot rebase` re-runs them.
- §3: the open test-code alerts were reviewed (window entries) rather than
  fixed in code: a renamed constant does not change what CodeQL tracks into a
  nonce or password parameter, and static assert messages would cost the
  failure output. `reviewed.json` went from 70 entries (45 expired) to 85,
  all matching: the 45 expired ones were dropped (those with no open alert
  are findings CodeQL no longer reports), and each of the 60 open alerts was
  re-checked and added (46 window, 14 whole-file).
- §4: the job also skips PRs against `main` (security updates, which the next
  release closes).
