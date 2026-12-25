# Structure budget (core + add-ons v2 dropped)

> **Status · 2026-12-21 · Plan only, add-ons dropped.** The user decided on
> 2026-12-21 to drop the core + add-ons idea entirely, the import-boundary
> gate included. The plan keeps the size budget, the untested ratchet, one
> refactor, the backlog triage, the dead-code report and CONTRIBUTING.md.
> See [Scope decision](#scope-decision-2026-12-21). Step 1 (the size
> budget gate) landed on 2026-12-21 and runs in CI (`ci-cd.yml`). Step 2
> (the burn-down) is under way: see its Progress notes. Steps 5 to 7 are
> not implemented.

The [v2 scope](#core-and-add-ons-v2) superseded the October and November
classifications (U1, U2 and U5) and is itself dropped by the scope decision
below. The original size and maintenance work remains. The 2026-11-22
review recorded those gates as unimplemented.
The earlier S5 and S7 file splits landed separately
([code screen handoff](code_screen_handoff.md)). Historical measurements
below describe the November tree. Recount before setting any baseline.

## Scope decision (2026-12-21)

**Active:** step 1 (size budget), step 2 (burn-down), the
`install_crypto_provider` move from step 4.1 as a plain refactor, step 5's
untested ratchet and backlog triage, step 6, step 7.

**Dropped:** the core/add-on classification (U1, U2, U5), presets, the
installation/Settings page, upgrade migration, delivery phases A–H, the
product acceptance checks, step 3 (inventory), step 4 (boundary gate,
`scripts/addon-boundary.*`), the rest of 4.1, and step 5's rules (a) and
(c). No plan carries a `Class:` line. Existing feature switches stay as
they are; none is added for this. The dropped sections stay below as a
record, each marked. Reopen a product split only with measured install and
download sizes for a core-only build and outside users asking for one.

**Why the product split went.** Recount on 2026-12-21 by decision 1's
rule, against 2026-11-14: 902k lines (716k), 123 files over 1,500 lines
(104), 144k lines over the limit (107k), `mobile_control/host.rs` 10,768
(9,220), 1,466 open untested pills (1,019). Step 1 had not landed. A rough
path-name classification puts v2's core at ~55% of the tree and Phone at
~15%; Mail is under 5% and 12 of the 22 add-ons under 2% each. Of ~165k
net new lines since mid-November, 57% went to core and 20% to Phone, so
add-on walls would not have held the growth. The per-add-on verification
matrix (enable, use, disable, restart, re-enable, each integration with a
participant missing, four platforms, two builds) lands on the one tester
the untested count already outruns. Payload savings were never measured:
the heavy frontend parts are lazy chunks and Voice is a Cargo feature.

**Why the boundary gate went too.** Rough count on 2026-12-21 of non-test
files outside an area that reach into it (name-matching greps, wiring
files included):

| Area | Rust files | TS files | Net lines since mid-November |
|---|---|---|---|
| Remote, Sync, VPN, HPC, Containers, VMs | 113 | 101 | +10k |
| Phone | 88 | not counted | +33k |
| Server & Sharing | 46 | not counted | small |
| Mail | 36 (21 only for `install_crypto_provider`) | 20 | +1.4k |
| Calendar + To-do | 18 | 31 | +49 |
| Voice | 1 | 18 | +2.4k |

Remote and Phone are woven through the rest: a project is local or remote
everywhere, and the phone exposes everything. Their baselines would be
hundreds of entries that never shrink. Voice and the server crates are
fenced by the compiler already (a Cargo feature, separate crates). That
leaves Mail and Calendar, ~7% of the tree and the two areas that barely
moved, against the cost of an inventory, a script, a baseline, CI wiring
and a say-so stop on every legitimate crossing.

## Core and add-ons v2

> **Dropped 2026-12-21** by the scope decision above. Kept as the record
> of what a product split would need.

### Core scope (U1)

A person with **Core only** can create or import a local project, start an
agent, coordinate work, review and commit changes, recover from mistakes
and resume after a restart. Every preset includes all the capabilities
below, including Minimal. None has an add-on switch.

| Area | Core responsibilities |
|---|---|
| Projects | Local folders, tags, boxes, project settings, switching, import and export |
| Git | Repository workflows, branches, worktrees, staging, commits, history, pull and push, hosting, PRs, CI and Git MCP |
| Workspace | Tabs, panes, detached windows, Classic and Lantern, side panel, command palette, terminal and session host |
| Agents | CLI installation and updates, sign-in, homes, skills, configuration, model selection, generic provider interface |
| Local Models | Ollama, llama.cpp, LM Studio, Lemonade, oMLX, model installation, queues and benchmarks |
| Remote Models | Remote inference endpoints, vLLM and model runtime tunnels |
| Tabby | Personal assistant, web research and navigation |
| AI Suggestions | Next prompts, prompt and editor completion, including Copilot completion |
| Interaction | Chat and terminal, work blocks, questions, approvals, context and usage indicators, attachments, changed files and basic diffs |
| Coordination | Agent tasks, tab messaging, helpers, file claims, project Board and handoffs |
| Sessions and automation | History, resume, stop and wake, schedules, prompt charts, warm-ups and auto-continue |
| Cockpit | Root console, projects, agents, pending decisions and upcoming work |
| Files and recovery | File tree, search, basic text editing, checkpoints and restore |
| Print | Print manager, printer integration and print MCP |
| System Monitor | Hardware, resource and disk usage analysis |
| Statistics | Detailed usage analysis, time tracking and daily recap |
| Platform | Fences, trust, permissions, credentials, data-loss protection, settings, themes, updates, notifications, help, onboarding and add-on management |

Core inclusion preserves existing feature switches, consent and access
controls. Choosing a preset does not install model runtimes, download
weights or connect to a model server. Keep model-specific connections
and tunnels usable without the Remote project add-on.

Ordinary pull and push work independently of Remote and Sync. Sync owns
lockstep between a local mirror and its remote project. If the Git executable
is missing, explain which operations need it and keep other workflows usable.
Checkpoints still require opt-in and a compatible Git version.

Keep the agent Board distinct from personal To-do. Preserve basic diff review
without a full viewer. An optional execution environment never replaces the
agent fence.

### Proposed add-on inventory (U2)

Each of the 22 names is a separate choice. Groups organize the page.
Maintenance status is independent of classification. This proposal retires
the blanket freeze rule and treats TabDeck as an active application,
including the presenter.

| Group | Add-on | Owns |
|---|---|---|
| Connectivity | Phone | Pairing, mobile host, phone and tablet UI, steering, offline files, notifications and linked desktops |
| Connectivity | Remote | SSH, SFTP, machines, port forwarding, remote projects and agent execution |
| Connectivity | Sync | Local mirrors, byte-sync, Git lockstep and divergence resolution |
| Connectivity | VPN | OpenVPN profiles, connection management and keep-connected |
| Connectivity | HPC | Cluster workspaces, Slurm, jobs and queues |
| Connectivity | Containers | Docker project environments |
| Connectivity | Virtual Machines | VM project environments |
| Connectivity | Server & Sharing | Hosted gateway, daemon deployment, browser client, users and shared projects |
| Development & AI | Voice | Dictation, read-aloud, hands-free use and voice navigation |
| Development & AI | Developer Tools | Python debugging, development servers, localhost previews and TensorBoard |
| Viewers & Editors | Code Editor | Advanced editing, language tools and completion UI |
| Viewers & Editors | Document Viewers | PDF, Markdown, HTML and OpenDocument |
| Viewers & Editors | Data Viewers | Tables, spreadsheets, structured JSON and YAML, SQLite and notebooks |
| Viewers & Editors | Media Viewers | Images, GIFs, audio and video |
| Viewers & Editors | 3D Viewer | STL, OBJ, PLY, GLB and 3MF, measurements and cross-sections |
| Viewers & Editors | Markup | Shared project markup objects, PDF ink, image annotation, frozen 3D views, agent review rounds and markup MCP |
| Viewers & Editors | LaTeX | TeX workspace, compilation, SyncTeX, Beamer and bibliography tools |
| Viewers & Editors | TabDeck | Creation, editing, animations, presenter, speaker console and phone controls |
| Productivity | Mail | Accounts, messages, composer, OpenPGP, mail AI and reply autocomplete |
| Productivity | Calendar | Events, CalDAV and shared calendars |
| Productivity | To-do | Personal boards, tasks and reminders |
| Productivity | Browser | Interactive web browsing |

The December revision draws on [agent coordination](tab_coordination_plan.md),
[model runtimes](context/local_runtimes.md), [markup objects](context/markup_objects.md),
[3D files](help/files-and-viewers.md), [mobile](help/mobile.md) and
[TabDeck](help/latex-and-presenter.md). [Deck editing and control on the
phone](phone_deck_plan.md) was in progress on 2026-12-20. The table assigns
ownership for that work too. Step 3 still needs to verify the code paths.

### Installation and Settings

**Open the Add-ons page during installation.** Use the same page, catalog,
dependency resolver and saved selection as **Settings → Add-ons**. The first
bundled release presents it automatically in the desktop first-run wizard
(`HowToStart`). Once selective downloads ship, present it before downloading
optional components. Carry the selection into first launch without asking
twice. A browser session never configures the host installation.

1. Welcome, language and appearance.
2. Choose a workspace preset. Fresh installs start with **Minimal**.
3. Open **Add-ons** for every preset, including Minimal and Full. Let the
   user review, customize and confirm the selection.
4. Offer agent setup, retaining the existing optional import and sign-in choices.
5. Open the workspace. Tailor lessons and follow-up setup prompts to enabled
   features. Keep the existing ability to skip or resume setup steps.

| Preset | Starting selection in addition to core |
|---|---|
| Minimal | None |
| Developer | Code Editor, Developer Tools |
| Researcher | Developer plus Remote, HPC, LaTeX, Data Viewers, Document Viewers, Markup and TabDeck |
| Personal workspace | Phone, Mail, Calendar, To-do, Browser, Voice |
| Full | All supported add-ons |
| Custom | Edit the current selection |

Presets set initial choices. Changing a preset definition later must never
change an existing installation. Show **Select all**, **Core only** and
**Restore preset**. Give each row an icon, short description, dependencies,
external software requirements, experimental status and additional size.
Show total install size, counting shared components once. Label bundled
components as included and unknown sizes as unknown. Do not promise disk
savings from a runtime switch.

Show and automatically select required dependencies before confirmation.
Explain what needs them. When deselecting a requirement, offer to disable
affected dependents together or cancel. Keep optional integrations optional.
Unsupported choices explain why they are unavailable. Back and resume keep
the draft. Skipping without confirmation uses Minimal on a fresh install.
Reopening onboarding must never reset a saved selection.

**Upgrade migration.** Preserve existing feature availability, explicit
off switches, consent and access restrictions. Distinguish an existing
profile without a selection from a new install. Migrate once, then leave
newly introduced add-ons off until selected. Never start a listener, connect
a VPN, pair a device or grant a permission just because a preset includes
that feature. Existing experimental and service-specific switches still apply.

### Registration and integrations (U5)

Core owns the catalog and extension points. Each add-on declares a stable ID,
availability, requirements, optional integrations and contributions to tabs,
panels, settings, search, file handlers, cockpit cards, commands, MCP tools,
routes, background services, onboarding and help. For example, the cockpit
renders pending decisions and Mail supplies its own cards.

Use shared interfaces for optional interactions. Activate a contribution only
when every participant is available, enabled and authorized. Step 3 separates
hard requirements from integrations before the installer selects dependencies.

| Combination | What becomes available |
|---|---|
| Phone | Project and agent workflows, Git review and local model controls, subject to device permissions |
| Phone + Mail or TabDeck | Independently expose mail or deck editing and clicker controls |
| Phone + 3D Viewer | Inspect models on the phone |
| Markup + Document Viewers, Media Viewers or 3D Viewer | Annotate PDFs, images or frozen model views respectively, with one shared record per marked file |
| LaTeX + TabDeck | Edit slide source and use Beamer overlays |
| Mail | Use a configured local model for mail AI and reply suggestions |
| Remote | Offer configured model runtimes to agents in remote projects |
| Remote + HPC | Submit and monitor cluster jobs |
| Voice | Navigate through Tabby by voice |
| Code Editor | Use core AI Suggestions in the advanced editor |

TabDeck can present on desktop without Phone. Calendar and To-do can each
operate alone and must preserve the other's records on every shared-store
write. Extract shared
rendering, sanitization and storage helpers where needed. Tabby's web lane
must retain its isolation even with Browser and Mail disabled.

Disabling an add-on removes its UI and contributions, stops its background
work and rejects direct calls through every backend entry point. Keep the
manager accessible. Resolve unsaved edits and active jobs before applying a
change. A disabled project provider leaves its projects visible but inactive.
Never reopen a remote, container or VM project as a local one. Preserve data,
settings and restorable tabs through disable, restart and re-enable.

### Delivery sequence

| Phase | Deliverable | Exit condition |
|---|---|---|
| A | Inventory and boundaries (steps 3–4) | Map ownership and existing dependencies. Block new direct imports. |
| B | Registry, migration and shared installation/Settings page | Verify fresh setup and upgrade with a pilot add-on such as Voice. |
| C | Extract applications | Browser, TabDeck, Mail, Calendar and To-do can be switched independently. Tabby retains isolated web access. |
| D | Extract viewers and creation tools | Each viewer group, Code Editor, Markup and LaTeX works with optional integrations absent. |
| E | Extract development and voice tools | Developer Tools and Voice can be disabled independently of core AI features. |
| F | Extract infrastructure | Remote, Sync, VPN, HPC, Containers and Virtual Machines can be omitted safely. |
| G | Extract Phone and Server & Sharing | Each host exposes only available, authorized contributions. All core acceptance checks pass with add-ons disabled. |
| H | Selective packaging and CI | Ship a smaller core-only build and verify it alongside the full build. Installation downloads only the selected components and their requirements. |

During extraction, expose a switch only when it controls the complete feature.
Keep the setup flow in development until Minimal can deliver the promised
core-only experience. The size budget and other maintenance steps below can
proceed independently of the product rollout.

## Why a size budget

The tree was ~870k lines on 2026-10-26 (desktop TS 490k, Rust 340k, phone
37k), written in five months, mostly by agents, with one human maintainer.
By decision 1's count (tests and dictionaries left out) it is 716k lines in
1,756 files on 2026-11-14; 104 of them are over 1,500 lines (107k lines over
that limit). The largest are `src-tauri/src/services/mobile_control/host.rs`
(9,220), `src-tauri/src/commands/mail.rs` (5,849),
`src-tauri/src/commands/projects.rs` (5,640), `src/stores/tabs.ts` (4,665),
`src-tauri/src/terminal/mod.rs` (4,440). Agents grow big files fastest,
because a big file is where the code they need already is.

Splits alone do not hold. In the 19 days after this plan was written, S7
took `FileViewerPane.tsx` from 10,870 lines to 406 and the tab store from
6,888 to 4,665, and the number of oversize files still rose from 99 to 104:
`mobile_control/host.rs` 7,952 → 9,220, `commands/project_transfer.rs`
3,091 → 3,945, and two files created on 2026-10-26 passed 3,000 lines
(`services/mcp/git_push_mcp.rs` 2,457 → 3,107, `services/mail/mail_pgp.rs`
2,111 → 3,613). Step 1 is the one step that stops this, so it lands first
and alone. Two goals:

1. **Maintainability:** every file small enough to read whole; a split that
   lands stays split.
2. **Scope:** keep all core workflows usable on their own. Let
   people choose the rest at installation and change it later. The November
   estimate of add-on size used the old boundary and cannot size this split.

### Budget and compatibility rules

1. **The size budget counts lines of non-test source.** `.ts`, `.tsx`, `.rs`
   (and `.mjs` under `scripts/`) that are tracked or untracked-not-ignored.
   Excluded: any `__tests__/` dir (`src/__tests__/` holds the phone's tests
   too; `mobile-web/` has none), `*.test.*`, sibling `tests.rs` (34 today,
   most from code screen S1) and crate `tests/` dirs (`src-tauri/tests/`),
   `src/lib/i18n/{en,de,es,fr,it}.ts` (dictionaries), generated files —
   first line starts `// Generated from` (`src/lib/transport/commandClasses.ts`,
   `src/lib/agents/agentCliTable.ts`) — `src-tauri/patches/` (the vendored
   `drag`) and `src/lib/untested.ts` (the pill register: one row per new
   feature, 281 commits in the 30 days before 2026-12-21; decided that day). There is no `vendor/`. An inline
   `#[cfg(test)] mod tests { … }` still counts: 24 of the oversize Rust files
   are over only because of one. That keeps code screen S1's direction
   (tests in a sibling `tests.rs`); the gate's failure message names the
   move when the file is over only by its test module, and cutting tests is
   never the fix (one line in the AGENTS.md Gates entry, step 1).
2. **New files: at most 1,500 lines** (U3, decided).
3. **Existing oversize files ratchet.** `scripts/size-budget-baseline.json`
   maps each oversize path to its current line count. A listed file may not
   exceed its number. `--update` only lowers numbers and drops entries that
   fell under the limit; raising one is a hand edit, visible in the diff, and
   needs the user's say-so, named in the commit message (2026-11-14: a
   reason alone is not enough, an agent can always supply one). A file moved
   by an S step takes its entry along in the same commit.
4. **One node script, no dependency.** `scripts/size-budget.mjs`, not ESLint
   `max-lines` (ESLint never sees the Rust half, and ~100 per-file overrides
   would swamp `eslint.config.js`) and not clippy `too_many_lines` (pedantic,
   hundreds of hits today). Function length is not gated in this plan.
5. **Separate selection, availability and authorization.** The add-on
   registry owns selection. A component must also be present in the build
   and allowed by existing settings and access checks. Step 4 enforces the
   source boundary. Phase H addresses physical packaging.
6. **Keep user state.** Disabling a feature preserves its data. A core-only
   build must round-trip state written by a full build.
7. **The backlog is moved, never deleted.** Stale items go to
   `todo/someday.md`; 🖐️ manual boxes and their platform children stay where
   they are.
8. **Dead-code tools are advisory.** They report; deletions follow the code
   screen's E rule (re-check with `rg`, delete together with their tests).
9. Hot shared files (`AGENTS.md`, the filemaps, `src/lib/untested.ts`,
   `services::command_class` + `commandClasses.ts`, `src/lib/i18n/`,
   `lib.rs`'s `generate_handler!`, `scripts/gates.sh`, `ci-cd.yml`,
   `scripts/ci-local.sh`) are edited by one step at a time; parallel
   implementers list their edits in the handoff and the main agent applies
   them at merge.

### Retained maintenance decisions

- **U3 Limit — decided:** 1,500 lines.
- **U4 Wording** of the three AGENTS.md rules in step 5 — still open; the
  step-5 implementer drafts it and the user approves before it lands.
- **U6 Form of step 5's rule (b) — decided 2026-11-14: ratchet with the
  user's say-so.** As written on 2026-10-26 ("a new feature in an active
  area lands with, or after, a fix or a verified item in the same area") the
  rule could not fail: some fix always came before. It becomes a per-area
  cap on the open untested pills, raised only with the user's say-so
  (step 5).

- **`lib.rs` headroom — decided 2026-12-21:** `src-tauri/src/lib.rs` entered
  the baseline at 3,500, not its measured 3,358. Every Tauri command adds a
  line to its `generate_handler!` list (~1,000 lines), so a zero-growth
  number would have failed the next new command in any session. Moving its
  non-list code out is the first item of step 2; after that the file sits
  far under the limit and the entry drops. First cut, 2026-12-21: the
  crash logger and the test module moved out (3,358 → 2,549), and the
  number went to 2,691, the same 142 lines of room. Until then never run
  `--update` on that path or on the whole tree: it would lower the number
  to the measured count and the headroom is gone (the check's "can
  tighten" note for it is expected).
- **Expect the gate to bite — measured 2026-12-21:** 197 of the 547
  non-merge commits of the previous 14 days grew a file now on the
  baseline. Each such change now needs an offsetting cut, a split or the
  user's say-so. The cheapest relief is step 2's first batch: 32 Rust files
  are over only because of an inline test module.

## Maintenance and boundary steps

### Step 1 — Size budget gate

New `scripts/size-budget.mjs`:

- File list: `git ls-files -co --exclude-standard` (the `-o` half is what
  `scripts/lib/changed.sh` adds for untracked files), filtered by decision 1;
  skips paths missing from the worktree (`-c` still lists a tracked file
  deleted but not staged) and non-regular files. Counts newline-terminated
  lines (`wc -l` semantics). Whole tree every run (~2,400 files, well under a
  second), so it is right under `--base` too.
- `--root <dir>`: run against another checkout (the tests' temp repos).
- Default mode: exit 1 listing every file over its budget
  (`path  lines / budget  (+n)`), else print one line
  (`size budget: ok, N files on the baseline, M lines over the limit`). An
  entry that is now lower than its number, under the limit or gone is noted
  (`K entries can tighten: --update`), never a failure.
- `--update [<path>…]`: rewrite the baseline, lowering numbers only and
  dropping files now under the limit or gone; refuses to raise a number.
  With paths, touches only those entries — the form a commit uses, because
  the worktree holds other sessions' uncommitted edits: a whole-tree
  `--update` can record a shrink that is not in the commit, and CI then fails
  that commit's file against its own baseline.
- `--report`: the 20 files furthest over the limit, then every Rust file
  over only because of an inline `mod tests { … }` (S1-style move), and the
  total lines over it — the number the S steps drive down.
- Spells no brand name: `scripts/brand-check.sh` fails on either name in
  `.mjs` code or strings (a comment may name the current one), and on the
  baseline JSON, which is plain paths. `scripts/lib/brand.sh` is not needed.

New `scripts/size-budget-baseline.json`: `--init`, refused once the file
exists, writes it from the current tree (104 entries on 2026-11-14, 107k
lines over the limit; 175 files would be over 1,000). After that only
`--update` and hand edits change it.

Wire it in:

- `scripts/gates.sh`: `gate size 1 node scripts/size-budget.mjs` after
  `gate brand`; add `size  always  node scripts/size-budget.mjs` to the
  `--list` heredoc and the size budget to the header comment's `always` line.
- `.github/workflows/ci-cd.yml`: the `brand` job is checkout-only (no Node
  step), so add the step to the `lint` job after "ci-local.sh mirrors this
  workflow", where the pinned Node is set up.
- `scripts/ci-local.sh`: a `STEPS` row `size|lint|<exact step name>|ci|always`
  next to `drift`. `ci-local.sh --check-drift` (run by that same lint job)
  fails on a ci-cd.yml Linux step that has no `STEPS`/`ALLOW` row, so CI
  enforces the mirror.
- `AGENTS.md` Gates block: one line,
  `scripts/size-budget.mjs   # files ≤ 1,500 lines; oversize ones only shrink`,
  plus "over the budget: split the file or move its inline tests to a
  sibling `tests.rs`, never delete tests; raising a baseline number needs
  the user's say-so".
- Filemap: a row after `../../scripts/gates.sh` in `docs/filemap_backend.md`
  (the scripts' rows live there; `brand-check` has none).

Tests: vitest, like `src/__tests__/shell/UntestedRegistry.test.ts`
(`spawnSync("node", ["scripts/…mjs", …])`), with throwaway repos built by
`mkdtempSync` + `git init` as in `src/__tests__/git/PrePushPreflight.test.ts`;
`scripts/test_*.py` are Python-only and run outside the gates. Cases: new file
over the limit fails; a baseline file that grew fails; `--update` lowers and
drops, never raises; `--update <path>` leaves other entries; `--init` refuses
an existing baseline; excluded paths and a deleted tracked file are ignored.
A later change to the script alone selects no vitest in gates.sh
(`changed.sh` counts `scripts/` as non-frontend), so run the file by hand:
`npx vitest run src/__tests__/shell/SizeBudget.test.ts`.

### Step 2 — Burn-down order (extends code screen S7)

> **Progress · 2026-12-21.** Landed: the crash logger and the test module
> out of `lib.rs` (3,358 → 2,549; still over, `run()` and the desktop
> window code remain), and the inline test modules of 32 Rust files moved
> to sibling files. Baseline 122 → 90 files, 144k → 133k lines over the
> limit. Two things a test move trips: the privacy scan reads moved lines
> as new (private-range addresses in fixtures), and
> `tests/project_tree_intent.rs` exempts files by exact path. Next: the
> rest of `lib.rs`, then the S7b list.

> **Progress · 2026-12-23.** The S7b list is written
> (`docs/code_screen_plan.md`) and eleven files left the baseline, each
> split in a worktree, reviewed independently where it was more than a
> move, and landed on its own gate run: `lib.rs` (2,583 → 1,192, into
> `desktop/`), `mobile_control/host.rs` (10,704 → 1,320, into `host/`),
> `commands/agents.rs` (4,017 → 945), the phone's `screens/Terminal.tsx`
> (3,899 → 1,264) and `api.ts` (2,815 → 34), `TerminalReaderView.tsx`
> (4,330 → 1,256), `TerminalView.tsx` (3,068 → 1,413), `types/index.ts`
> (2,623 → 15), `MobileBridgeHost.tsx` (3,745 → 1,438), `AppShell.tsx`
> (1,688 → 1,361), `ProjectFilesView.tsx` (3,525 → 687). Baseline 90 → 79
> files, 131k → 104k lines over the limit. What a split trips beyond the
> 12-21 notes: source scans that read a file by path (Rust `include_str!`
> of a frontend file, `?raw` and `readFileSync` tests) follow the code and
> stay as narrow; `build.rs` now reads one level of
> `commands/<module>/*.rs`, so a command file can be split into a folder;
> a component cut into hooks needs an old-against-new run, not only a
> line comparison. `agent/agent_transcript.rs` followed the same day
> (3,624 → 771), `commands/ollama.rs` (5,046 → 1,017) and
> `mobile_control/headless.rs` (3,159 → 728): fourteen files that day,
> baseline 76 files. Left of S7b: `DeckView.tsx` and the phone's
> `MarkupView.tsx`, which wait for the deck and markup work in flight
> on them (the user's decision, 2026-12-23).

S5 and S7 landed on 2026-10-26 and several files they touched are still
among the largest (`commands/mail.rs` 5,849, `commands/projects.rs` 5,640,
`stores/tabs.ts` 4,665, `commands/ollama.rs` 4,227, `git_peer.rs` 4,167,
`FileTree.tsx` 4,053, mobile `Terminal.tsx` 3,223; S7's Rust function
splits were not done). So the order is taken fresh from `--report` on the
day this step starts, never from a list in this file.

First, `src-tauri/src/lib.rs`: move its non-list code out (the headroom
decision above). Then, cheapest: the Rust files over only because of an inline
`mod tests { … }` (32 on 2026-12-21; `--report` lists
them) get S1's move to a sibling `tests.rs` — mechanical, check
`include_str!` source-scan tests first.

Then an **S7b** list in `docs/code_screen_plan.md`: the 15 oversize files
with the most commits in the last 30 days (`git log --since=30.days
--format= --name-only | sort | uniq -c`, joined with the baseline), ties
broken by lines over the limit. That is round 2's criterion
(`docs/structure_split_plan.md`: a file's size costs something only when
someone has to open it); size alone would put rarely edited files first.
Left out: `src-tauri/src/lib.rs` (3,188; ~850 of its lines are the one
`generate_handler!` list, which cannot be split) and files that have their
own plan (`PdfViewer.tsx`: `docs/pdf_viewer_split_plan.md`; the phone
composer, `AgentsPanel`, `TexView`: `docs/structure_split_plan.md`).

For scale, the 15 largest on 2026-11-14:
`services/mobile_control/host.rs` 9,220 · `commands/mail.rs` 5,849 ·
`commands/projects.rs` 5,640 · `stores/tabs.ts` 4,665 ·
`terminal/mod.rs` 4,440 · `commands/ollama.rs` 4,227 ·
`services/git/git_peer.rs` 4,167 · `commands/apps.rs` 4,151 ·
`services/mail/mail_store.rs` 4,111 · `services/root_mcp.rs` 4,083 ·
`files/FileTree.tsx` 4,053 · `lib/viewers/tex/tex.ts` 4,041 ·
`commands/project_transfer.rs` 3,945 · `sysstat.rs` 3,621 ·
`services/mail/mail_pgp.rs` 3,613.

One file per commit, each running `--update <old> <new…>` so the baseline
shrinks with the split; a moved file takes its entry along (decision 3).
A split of `mobile_control/host.rs` puts each add-on's routes (mail,
calendar, to-do) in a module of their own, as `mobile_control/assistant.rs`
already is, and names that module in step 4's table.
Code screen rules: quiet tree, the user's go-ahead per S step, `git mv` of
the original to the part that keeps most of it, for blame.

### Step 3 — Add-on inventory (read-only)

> **Dropped 2026-12-21** (scope decision). Kept as a record.

For each add-on in the v2 inventory, record the following fields. Start
from the historical appendix and re-check every path. Include required and
optional dependencies, background work, persistent data, settings for the
upgrade migration, platform support and shared code. Identify services that
must remain available for safe restore, export and migration in core only.

| Add-on | Runtime gate | Its paths (Rust / desktop TS / phone) | Rust module names | Wiring files | Core → add-on crossings | Lines (TS / Rust) | Daemon? |
|---|---|---|---|---|---|---|---|

Sources: `src/lib/experimental.ts`, `src-tauri/src/schema/settings.rs`, the
filemaps, `services::command_class`, `services::server::features_of`,
`commands/mod.rs`, `mobile_control/host.rs`'s `/api/v1/*` routes, the root
MCP tool families (`root_mcp_security.rs`). "Its paths" and "Rust module
names" become step 4's `addons` table. "Wiring files" are the places where
an add-on is registered, listed, migrated or exported. Limit exemptions to
those roles. Split mixed files before treating them as wiring. "Core → add-on crossings" is everything
else outside the add-on that reaches into it; step 4 records those as the
baseline and 4.1 removes the simplest ones. Record runtime calls as well.
The daemon's command class `core` describes transport access and says
nothing about membership in the product core.

### Step 4 — Add-on boundary gate

> **Dropped 2026-12-21** (scope decision). Kept as a record; no
> `scripts/addon-boundary.*` is built.

The boundary is a rule on imports, checked in both languages: **code outside
an add-on does not reach into it**, except from a wiring file. An add-on may
use the core freely. Track both core imports of add-ons (Tabby reaching into
Browser) and imports between add-ons (Browser using Mail's sanitiser).

New `scripts/addon-boundary.mjs`, no dependency, the size budget's shape:

- File list and exclusions as in decision 1 (a test may import anything).
- **TypeScript** (`src/`, `mobile-web/`, `shared/`): every `from "…"` and
  `import("…")` specifier that is relative (the repo has no path alias) is
  resolved against the file list (`.ts`, `.tsx`, `/index.ts(x)`); a
  specifier that lands in an add-on's paths from a file outside them is a
  crossing.
- **Rust** (`src-tauri/`, `src-core/`, `src-serverd/`, `src-gateway/`): a
  non-comment line outside the add-on's paths that names one of its modules
  as a path segment (`mail_engine::`, `::mail_sanitize`, `services::mail`,
  `commands::calendar`) is a crossing. Text match, no parser: the module
  names are distinctive, and a generic one (`mail`, `calendar`, `voice`)
  counts only next to `::`.
- Default mode: exit 1 listing every crossing that is neither in a wiring
  file nor in the baseline (`file → add-on  (line)`), else one line
  (`add-on boundary: ok, N crossings on the baseline`). A baseline entry
  that no longer crosses is noted (`K entries can go: --update`), never a
  failure.
- `--update [<path>…]`: drops baseline entries that no longer cross; never
  adds one. With paths, touches only those files' entries (the shared tree
  holds other sessions' edits, as in step 1).
- `--init`: writes the baseline from the current tree; refused once the
  file has one.
- `--report`: crossings per add-on, most first — the list 4.1 and the S7b
  splits work down.
- Spells no brand name (`scripts/brand-check.sh` reads `.mjs` and the JSON).

New `scripts/addon-boundary.json`, three parts:

- `addons`: name → `paths` (path prefixes and files) and `rust` (module
  names), from step 3. A new add-on file outside the listed paths counts as
  core, so a new add-on, or a new folder of an old one, gets its row in the
  commit that creates the file.
- `wiring`: file → role, the files step 3 found. Candidates (step 3
  confirms each): Rust `lib.rs` (command registration), `commands/mod.rs`,
  `services/mod.rs`, `services/command_class.rs`, `schema/` (types never
  move), `services/server/mod.rs` (`features_of`),
  `root_mcp/root_mcp_security.rs` (tool families), and the code that
  migrates, exports or re-keys add-on state (`brand_migration`,
  `project_transfer`, `server/vault/rotation.rs`); TS the tab-kind switch
  (`tabs/TabPane.tsx`, `layout/AppShell.tsx`, `layout/DetachedApp.tsx`,
  `fileViewer/lazyViewers.ts`), `layout/SettingsPanel.tsx`,
  `lib/experimentalSweep.ts`, `src/App.tsx`, `mobile-web/src/App.tsx`.
  `mobile_control/host.rs` is **not** wiring: its add-on routes go on the
  baseline and leave with its split (step 2).
- `baseline`: file → the add-ons it reaches today. Only shrinks. Adding an
  entry or a wiring file is a hand edit, visible in the diff, and needs the
  user's say-so, named in the commit message.

Historical counts from 2026-11-14 use the previous scope and include wiring
files. Recount against U2 in step 3. Rust files outside each former grouping:
mail 38 (most only for `install_crypto_provider`), calendar + to-do 19,
browser ~12, Tabby ~8. TS files outside that import from it: calendar +
to-do 30, mail 19, voice 17, Tabby 6, presenter 5, browser 4, recap 3,
print 2.

Wire it in, as step 1 does for the size budget:

- `scripts/gates.sh`: `gate boundary 1 node scripts/addon-boundary.mjs`
  after `gate size`; the `--list` heredoc row and the header comment's
  `always` line.
- `.github/workflows/ci-cd.yml`: a step in the `lint` job beside the size
  budget's; `scripts/ci-local.sh`: its `STEPS` row
  (`boundary|lint|<exact step name>|ci|always`).
- `AGENTS.md` Gates block: one line,
  `scripts/addon-boundary.mjs   # core never imports an add-on; listed crossings only shrink`.
- Filemap: a row beside the size budget's in `docs/filemap_backend.md`.

Tests: vitest with throwaway repos, like step 1's
(`src/__tests__/shell/AddonBoundary.test.ts`, run by hand after a change to
the script alone). Cases: a new core → add-on import fails, in TS and in
Rust; add-on → core passes; a wiring file passes; a baselined crossing
passes and `--update` drops it once it is gone; `--update` never adds; a
Rust mention in a comment and an import from a test file are ignored; an
add-on → add-on import fails.

#### 4.1 — Initial dependency cleanup (one change per commit)

> **Dropped 2026-12-21** (scope decision). Only the
> `install_crypto_provider` move stays, as a plain refactor with no
> baseline to update.

Each is a pure move that empties part of the baseline; the commit runs
`--update <its files>`.

- `install_crypto_provider` (the process-wide rustls provider, nothing in
  it is mail's) moves out of `services/mail/mail_engine.rs` into a shared
  module; 22 references outside mail follow it. This clears most of mail's
  Rust entries.
- `mail_sanitize::sanitize_message_html` is called by
  `services/browser_engine.rs` for the web lane. It moves beside the parts
  `app-core`'s `web_safety` already took from `mail_sanitize` (if `ammonia`
  may live in `app-core`; else a shared module in `services/`), and
  `mail_sanitize` re-exports it as it does for those.
- Shared date and alert helpers that sit in an add-on's folder but are used
  across the core (`common/DateField.tsx` and the prompt charts import from
  the calendar's; `lib/alerts.ts` from mail's and the calendar's): step 3
  names which are helpers that belong in `src/lib/` and which are real
  uses of the add-on.

Keep these initial moves independent from the packaging work in phase H.

### Step 5 — Process rules and backlog triage

- `AGENTS.md` Conventions, wording per U4. Rules (a) and (c) were dropped
  on 2026-12-21 (scope decision); only (b) remains:
  (a) *Keep every core workflow usable with all add-ons
  disabled. Register optional contributions through shared interfaces.
  Enforce availability and authorization at the backend too.*
  (b) *An area's open untested pills never exceed its number in
  `scripts/untested-baseline.json`: a new pill needs one of that area
  stamped tested first, or the user's say-so to raise the number.*
  (c) *A new `docs/*_plan.md` states `Class: core` or `Class: add-on
  (<name>)` in its status block; a new add-on gets its row in
  `scripts/addon-boundary.json` in the commit that creates its first file.*
- Untested ratchet (rule b, U6): a `budget` command in
  `scripts/untested.mjs` beside `check`, and
  `scripts/untested-baseline.json` mapping each `area` of
  `src/lib/untested.ts` to its count of open rows (no `tested`) on the day
  it lands — 1,019 in all on 2026-11-14: mobile 326, agents 141, layout
  112, projects 90, embed 75, files 64, lib 59, mail 46, shell 36, header
  28, tabs 25, calendar 17, the rest smaller.
  - `npm run untested -- budget`: exit 1 naming each area whose open count
    is over its number, or that has no number; else one line with the
    total.
  - Stamping a row tested (`-- tested <id>`, the user's step) lowers the
    area's open count and so leaves room for one new pill. The number
    itself moves only by `-- budget --update`, which lowers each to the
    current count and never raises; run it when the gained ground should
    stay gained.
  - Raising a number, or adding an area, is a hand edit of the JSON,
    visible in the diff, with the user's say-so named in the commit
    message. An agent asks before it adds the pill, not after.
  - `area` is free text: a pill filed under a roomier area to get past the
    cap is a review finding, and the rule's wording says so.
  - Wired like `npm run lint`: `gate untested` in `scripts/gates.sh` on a
    frontend change, a step in ci-cd.yml's `lint` job, its `STEPS` row in
    `scripts/ci-local.sh`, one line in the AGENTS.md Gates block. Tests in
    `src/__tests__/shell/UntestedRegistry.test.ts`: over the number fails,
    an unknown area fails, `--update` lowers and never raises.
- Backlog: the unit is an *entry* — a numbered item (`15. **Title.** …`,
  the backlog's main form) with its indented lines and child bullets, or a
  top-level `- [ ]` task. An entry is stale when its *newest* line is over 60
  days old by `author-time` from `git blame --line-porcelain -w
  --ignore-rev e85e04d9 --ignore-rev cd371114` — those two rewrote ~1,350
  todo lines and added ~4,300 in bulk (the per-platform 🖐️ pairs, 2026-09-21; the rename's
  prose pass, 2026-10-01) and would make every touched entry look fresh;
  re-check `git log --shortstat -- todo/` for newer bulk commits first.
  Blame cannot see an entry moved between group files (it looks new): such
  entries stay, which errs safe. An entry that holds an open 🖐️ box stays
  whole (never split from its platform children); `scripts/parse-qa.mjs`
  reads only `group-*.md`, so a moved one would vanish from the QA Runner.
  Stale entries move to `todo/someday.md` under the same group heading,
  text and `#number` unchanged (code, docs and commits cite them). First the
  candidate list (group, number, title, last date) goes in the handoff;
  then one commit, no other edits to the files (up to 290 KB: find the range
  with `rg -n`, edit by range, never read or rewrite whole). `done.md` is
  untouched; `dev_todo` (the Todo view) lists `someday.md` after the groups
  by itself.

### Step 6 — Dead-code report (advisory)

`scripts/dead-code.sh`, printing a report and never failing. Neither tool is
in the repo or on the host today.

- `npx knip`, one root run: the phone app has no `package.json` of its own
  (one root `package.json`, phone via `tsconfig.mobile.json` +
  `vite.mobile.config.ts`). A root `knip.json` names every entry, since
  knip's Vite plugin reads only `vite.config.ts`: desktop `src/main.tsx`,
  web `src/main-web.tsx`, the phone and pdf-frame entries of
  `vite.mobile.config.ts` / `vite.pdf-frame.config.ts`, `shared/`, the
  vitest files, `scripts/*.mjs`. Pinned devDependency (lockfile churn in the
  fence: merge entries by hand, see the dep-bump notes).
- `cargo machete` at the workspace root (all four crates). `~/.cargo` is
  read-only in the fence, so the user installs it outside, like the
  toolchain; missing → reported as MISSING, never skipped silently. A dep
  used only through a macro or `build.rs` gets a
  `[package.metadata.cargo-machete] ignored` entry with a comment.
- Uncalled Tauri commands, which neither tool sees (`invoke("…")` strings):
  each `services::command_class` row with no `rg -w` hit in `src/`,
  `mobile-web/`, `shared/`, `src-gateway/`, `src-serverd/`, the MCP servers
  or `scripts/` — the check behind 59917cac.

Not a CI gate. First run's findings are verified and deleted under the E
rule in separate commits (a command goes with its registration,
`command_class` row and regenerated `commandClasses.ts`).

### Step 7 — CONTRIBUTING.md

New file at the root (none exists, `.github/` has no templates). Short,
pointing rather than repeating: build from source (README "Building from
source"), `git config core.hooksPath .githooks` once per clone, commits
under the GitHub `noreply` address (`privacy-check.sh` runs on every PR and
refuses any other author/committer email), the gates (`scripts/gates.sh`,
the size budget and the add-on boundary; `scripts/ci-local.sh` before a
push), `AGENTS.md`
invariants for anyone using an agent, the brand check, `develop` as the PR
target (`main` releases), the file maps, the add-on catalog and contribution rules, how to pick an
issue. The plan proposes five good-first-issue
candidates (small, one subsystem, testable without a live window); labelling
them on GitHub is the user's step.

## Phase H — packaging constraints

> **Dropped 2026-12-21** (scope decision). Kept as a record.

Measure installed size, download size and startup work for Minimal and Full
on each supported platform. Use frontend bundles, Rust features or separate
packages where they remove real payload. Keep one catalog across installer,
desktop and backend. A missing component stays unavailable until a compatible
package installs successfully. A failed download must preserve the previous
working selection. Support adding components later from Settings.

Mail is a useful stress test. The November review found dependencies on
server vault rotation, root MCP, the fence, OpenVPN, VM proxy, AI settings
and storage. Resolve those crossings and verify that a build without Mail
can still migrate, export and re-key saved state. Revisit the shelved S9
schema move separately if a service crate needs it.

The cfg-gating constraints verified on 2026-10-26 are step 4 of this file
at commit 22ded3530 — `build.rs` copying only a single-line `#[cfg]`,
`generate_handler!`'s per-entry cfg against the `command_class` test,
`command_class` rows staying unconditional, migration and re-key code
staying compiled, never a cfg on a `schema/` field, the daemon's and the
cross-OS feature lists. Re-verify them before use.

## Organisation of the maintenance steps

Steps 1–7 cover maintenance and enforcement. The product phases above
change user-visible behaviour and have separate acceptance checks.

- Step 1: one implementer, first and alone; covered by the final review.
- Step 3: one read-only investigator; its table is step 4's input.
- Step 4: one implementer (script, table, baseline, gate wiring) with a
  per-step reviewer who checks the `addons` paths against the tree — a
  missing path makes an add-on's file count as core, and the gate then
  guards nothing there. 4.1: one implementer per cut, sequentially (each
  edits the baseline).
- Step 5: one implementer for the untested ratchet, one for the rules and
  the backlog triage; step 7: one implementer. All covered by the final
  review.
- Step 2: rides code screen S, sequential, user go-ahead per file.
- Step 6: one implementer; deletions reviewed by the final review.

Bound: ≤ 5 subagents at once, ≤ 3 running cargo. Dependencies: 1 → 2;
3 → 4 → 4.1; 1 and 4 run one after the other (both edit `gates.sh`,
`ci-cd.yml`, `ci-local.sh` and the AGENTS.md Gates block), and so does
step 5's untested ratchet; step 5's three rules wait for the user's U4
approval, and rule (c) for step 4's table; the backlog triage and step 6
are independent; 7 goes last (it names the gates of steps 1, 4 and 5).

### Maintenance order

1. **Step 1, now.** Every week before `--init` raises the numbers it
   freezes (five more oversize files and 1,268 more lines in `host.rs`
   between 2026-10-26 and 2026-11-14).
2. Step 3, then step 4. `--init` of the boundary baseline has the same
   urgency in small: each new crossing before it is one more entry.
3. Step 5: the untested ratchet as soon as steps 1 and 4 are out of the
   gate files (its baseline grows with every new pill, too), the rules once
   U4's wording is approved; step 2's S7b list any time after step 1.
4. 4.1's cuts, step 6 and step 7 as time allows.

A split that is running in the shared tree (`docs/pdf_viewer_split_plan.md`
on 2026-11-14) is not waited for: `--init` records whatever the files
measure that day, and the split's own commits lower the numbers with
`--update <paths>`.

### Agent steps

| Agent step | Plan steps | Main files | Review |
|---|---|---|---|
| 1 | 1 | scripts/size-budget.mjs, size-budget-baseline.json, gates.sh, ci-cd.yml, ci-local.sh, AGENTS.md | final |
| 2 | 3 | read-only; appendix of this plan | main agent |
| 3 | 4 | scripts/addon-boundary.mjs, addon-boundary.json, gates.sh, ci-cd.yml, ci-local.sh, AGENTS.md | per-step + final |
| 4…n | 4.1 | one cut each: the moved helper, its callers, the baseline | final |
| n+1 | 5 (ratchet) | scripts/untested.mjs, untested-baseline.json, gates.sh, ci-cd.yml, ci-local.sh, AGENTS.md | final |
| n+2 | 5 (rules, backlog) + 7 | AGENTS.md, todo/*.md, todo/someday.md, CONTRIBUTING.md | final |
| n+3 | 6 | scripts/dead-code.sh, package.json | final |
| S7b | 2 | per file | code screen rules |

## Verification

### Product acceptance checks

> **Dropped 2026-12-21** (scope decision). Kept as a record.

- **Fresh install.** Exercise each preset, Core only, Select all, Restore
  preset, dependency changes, Back, Skip and resume. Confirm the page opens
  automatically, appears once and shows the same choices later in Settings.
  Check sizes, unsupported components and onboarding with add-ons disabled.
- **Upgrade.** Test an existing full profile, a profile with explicit opt-outs
  and a previously migrated profile. Check saved access restrictions, accounts,
  projects and open tabs. A newly introduced add-on stays off.
- **Core only.** Create a project, start an agent, answer a question, coordinate
  a helper, review a diff and resume after restart. With all add-ons off,
  stage and commit changes, inspect history, push to and pull from a test
  repository and exercise opt-in checkpoint restore. Verify that a missing
  Git executable leaves unrelated workflows usable.
- **Core services.** With all add-ons off, verify Print and its MCP tools
  without a viewer, System Monitor and Statistics including daily recap.
  Exercise local and remote inference, including a model tunnel without
  Remote. Check prompt suggestions without Code Editor and Tabby's isolated
  web research without Browser or Mail. Verify that disabled AI settings
  and existing permissions still apply.
- **Per add-on.** Enable, use, disable, restart and re-enable. Check saved data,
  absent UI, idle services and rejected direct calls, including MCP, mobile and
  daemon routes where applicable. Test unsaved work and unavailable project
  providers. Exercise each integration with each participant missing.
- **Packaging.** Build and test both Minimal and Full in CI, including frontend
  and Rust coverage, alongside the daemon checks. Verify omitted assets, failed
  downloads and subsequent installation from Settings. Check installation and
  upgrades on Linux, Windows and macOS before shipping.

### Maintenance checks

- Size budget: its tests (the over-limit file lives in their temp repo —
  never a scratch file in the shared tree, where other sessions' gates
  would trip on it or commit it); `scripts/gates.sh -n` shows `run size`
  and `--list` lists it; `ci-local.sh --check-drift` and `brand-check.sh`
  pass; `--update` right after `--init` leaves the baseline byte-identical
  (`cmp` against a copy).
- Add-on boundary: its tests (in their temp repos); `scripts/gates.sh -n`
  shows `run boundary` and `--list` lists it; `ci-local.sh --check-drift`
  and `brand-check.sh` pass; `--update` right after `--init` leaves the
  baseline byte-identical; the reviewer's spot check: for each add-on, one
  file picked from the tree is inside its `paths`, and a scratch import of
  it from a core file (in a temp copy, never the shared tree) fails.
- 4.1's cuts: `scripts/gates.sh` for the touched crates; the moved function
  is byte-identical; `npm run backend:stale` after Rust edits.
- Untested ratchet: its tests; `npm run untested -- budget` passes on the
  day's tree and `-- check` still does; `scripts/gates.sh -n` shows it on a
  frontend change; `ci-local.sh --check-drift` passes.
- Backlog: across `todo/*.md` (with `someday.md`), numbered entries and
  `- [ ]`/`- [x]` boxes before = after (moved, not lost); `rg -c '🖐️'
  todo/group-*.md` unchanged per file.
- Dead-code report: exits 0 with a tool missing and names it.

## Outside this plan

- Deleting user data or removing existing features from the full product.
- ESLint `max-lines`, clippy `too_many_lines`, function-length gates.
- Splitting `src/styles/*.css` (`@import` order is load-bearing; code screen
  decision 5), regrouping `commands/*.rs` beyond one level (`build.rs` reads
  `commands/*.rs` and `commands/<module>/*.rs`, the module re-exporting its
  parts, and nothing deeper).

## Appendix — historical inventory for step 3

These October–November estimates cover only the earlier scope. Preserve
them as leads for the inventory, including old runtime gates and command
classes. Use U1 and U2 for current ownership. Print, Tabby, daily recap
(Statistics) and Copilot completion (AI Suggestions) now belong to core.
Deck editing and presenting belong to TabDeck. A question mark indicates
an unchecked entry.

Crates are Linux, of ~800 in the tree. Rough lines: mail ~26k Rust / ~12k TS,
calendar ~6k / ~6k, to-do ~4k TS, presenter 0.8k / ~11k (deck files, some
were previously counted as core viewer), print 1.5k / 2.4k, Tabby 3.8k / 0.8k, browser 3.3k /
1.2k, Copilot 2.2k Rust, voice 3.8k Rust, recap 0.8k TS.

| Add-on | Runtime gate | Rust (commands' class) | Core → add-on calls | Own crates | Daemon? |
|---|---|---|---|---|---|
| Mail (+AI, OpenPGP) | exp. `mail_client`; phone `mail_read`/`_actions`/`_reply` | `services/mail/` (15 files), `commands/mail.rs`, `root_mcp/root_mcp_mail.rs`, `schema/mail.rs`; 74 core, 1 client; phone `/api/v1/mail*` | `install_crypto_provider` (~20 callers), `mail_sanitize` (browser, web lane), `mail_crypt` (vault rotation), `mail_rekey` (phone status), VM `mail_reader` | ~63 (mail-parser/-builder/-send, async-imap, pgp + deps); argon2, ammonia shared | yes |
| Calendar/CalDAV | none; `calendar_global_app` | `commands/{caldav,calendar,shared_calendar}.rs`, `commands/calendar/`, `services/calendar/`; core; phone `/api/v1/calendar` | — | 3 (psl, psl-types, roxmltree) | yes; gateway calendar hub |
| To-do board | setting `todo_board` | `services/calendar/todo_board.rs`; shares the calendar store; phone `/api/v1/todo` | — | 0 | yes |
| Print manager | none (tab kind `print_manager`) | `commands/printing.rs`, desktop-only; client | — | 0 | no |
| Deck presenter | exp. `deck_presenter` | `commands/presenter.rs`, desktop-only; client | — | 0 | no |
| Daily recap | setting `daily_stats_recap` | frontend only (`components/stats/StatsRecap*`) | — | 0 | n/a |
| Tabby assistant | exp. `assistant` | `commands/assistant.rs`, `services/agent/assistant.rs`, `mcp/web_lane.rs`, `mobile_control/assistant.rs`; core | — (it calls browser + mail) | 0 | ? |
| Web browser | exp. `web_browser` | `commands/browser.rs`, `services/browser_engine.rs`; 6 client, 2 core | Tabby's web lane | 0 | ? |
| Copilot completion | exp. `copilot_completion` | `commands/copilot.rs`, `services/copilot/`; core | ? | 0 | ? |
| Voice | Cargo `voice`/`voice-io` (stub) | `commands/voice.rs`, `services/voice/`, desktop-only; client | — | 6 (whisper-rs(-sys), cpal, alsa(-sys), dasp_sample; tts off Linux) | no |
