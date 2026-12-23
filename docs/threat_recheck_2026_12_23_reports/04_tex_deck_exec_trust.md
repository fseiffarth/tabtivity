# 04 Project code run on the host, TeX, decks and presenting — full threat reanalysis 2026-12-23

HEAD `cdc8abfad`. Backend paths are below `src-tauri/src/`, frontend paths below `src/`.

## Coverage

**Files read whole:** `services/exec_trust.rs`, `commands/exec_trust.rs`, `lib/execTrust.ts`; `commands/tex.rs`, `commands/tex/{biber,host,source}.rs`; `services/synctex.rs`, `services/synctex/{names,remote}.rs`, `commands/synctex.rs`; `commands/format.rs`, `commands/ide.rs`, `commands/default_apps.rs`, `commands/presenter.rs`, `commands/project_docs.rs`, `commands/skills.rs`, `commands/project_runtime.rs`; non-test parts of `services/{skills,ide_detect,project_runtime}.rs`; `services/agent/deck_skill.rs`; `lib/viewers/deck/{model,sidecar,beamerNotes,beamerNav,slideTex,export,shapes}.ts`; `components/embed/deck/{deckAssets,deckFonts,deckBase,gifPlayback,useSeededDeck}.ts`, `DeckAudienceApp`, `DeckSpeakerApp`, `VideoInterstitialView`, `DeckObjectView`; `lib/viewers/pdfPresent.ts`, `components/embed/present/useSeedRequest.ts`; `lib/viewers/tex/{openTexWorkspace,hostTexBuild,texPreview,texPdfLink,texUsage}.ts`.

**Files read in part:** `commands/python.rs`, `commands/apps.rs`, `commands/presenter/fullscreen.rs`, `services/git/git_hardened.rs`, `commands/git.rs`, `git_pull.rs`, `git_publish.rs`, `paths.rs`, `services/scaffold.rs`, `services/spell.rs`, `services/sandbox.rs` (create args, image build, preflight, source detection), `services/launch_prep.rs` (first 120 lines), `commands/projects.rs` (container toggle), `commands/boxes.rs` (docs and links blocks), `commands/fs.rs` (archive extraction, byte reads), `lib/terminal/pythonRun.ts` (quoting and run plan), `lib/viewers/deck/{present,fonts}.ts`, `lib/viewers/tex/bib.ts`, `DeckView`, `TexView`, `PresentationOverlay`, `ProjectDialog`, `ProjectPill`, `lib/installCommand.ts`, `capabilities/default.json`.

**Not read (and why):** rest of `launch_prep.rs` and `sandbox.rs` (fence and container reviewers); most of the TeX highlighter `lib/viewers/tex/tex.ts` (gap 155's highlighter case was not re-measured); `reverseMath`/`reverseWord`; deck ink, snapping, icons and templates; most of `deck/presenter/*`; `shellScriptRun.ts` and `runArgsFormat.ts`; the remote scaffold.

**Synthetic checks run** (all in `work/04/`, harness `lib.sh`; real `latexmk` 4.87, TeX Live 2025, git 2.53.0, prettier 3.9.10, on Linux):

| Script | Shows |
|---|---|
| `t1_rc_and_names.sh` | `latexmkrc` as a `/proc/self/cwd` link; file names as latexmk option and as shell text |
| `t2_retry.sh` | dangling `latexmkrc` link plus the format-error retry |
| `t3_doc_content.sh` | document text alone runs a shell command (case G yes; a shipped `.fdb_latexmk`, case F, no) |
| `t4_hook_link.sh`, `t5_git_keys.sh` | hook link; git config keys the gate does not list |
| `t6`, `t7`, `t8_prettier*.sh` | Prettier config link, option injection, parse-failure shapes |
| `t9_deck.mjs`, `b/run.mjs`, `b/roman.mjs` | deck numbers and parsers; the `b/` scripts run the app's own modules, bundled into the work folder |
| `t10_image.sh` | image string in the pull command, with a stub `docker` |
| `t11_fmt.sh` | preamble format built in project A changes a build in project B |
| `t12_localfmt.sh` | a `pdflatex.fmt` in the project folder is loaded instead of the installed one |

These scripts replay the app's command lines. The Rust and TypeScript around them was read, not run, and nothing was tried in the live app. The first run of `t10` called the real docker client by mistake with a made-up image name; there was no daemon, so nothing was pulled.

## New findings

### F04-1 The text of a `.tex` file runs a shell command when Build is pressed — severity: medium — tier 4 — confidence: confirmed — platforms: Linux, macOS (Windows not tried)

Fix this one first. The scale makes it medium because it needs a click, but the click is the routine Build, there is no question, and an agent inside the fence can write the file.

- An agent or a sender puts three lines in a `.tex`. The document creates a file whose name contains a backtick command and prints the log line latexmk looks for. latexmk then runs `makeindex` on that name through a shell, and the command runs on the host as the user.
- Path: Build (`components/embed/TexView.tsx:799`, `components/files/FileTree.tsx:2550`, `components/embed/deck/DeckView.tsx:1255`, `:1478`, `:1549`, `DeckSlideTex.tsx:191`) → `compile_tex` (`commands/tex.rs:1171`) → `compile_tex_blocking` (`:1302`) → `exec_trust::require(Latexmkrc)` finds no rc file and passes (`:1399`) → unfenced latexmk run (`:1416`). latexmk reads `Writing index file q`cmd`.idx` from the log and calls `makeindex -o "q`cmd`.ind" "q`cmd`.idx"` through `system`; double quotes do not stop backticks.
- Why the defences miss it: `-no-shell-escape` and `openout_any=p` bind the TeX engine, not latexmk. The trust question covers rc files only. `log_shows_shell_escape` (`tex.rs:751`) looks for the engine's own `\write18` lines.
- Impact: code execution outside the fence with the user's rights, from document text alone. The background Compile on a project's host (`commands/tex/host.rs`) runs latexmk the same way, there as the remote login (read, not run).
- Suggested fix: run a pressed build through `run_in_fence` / `agent_fence::one_shot_command` as `compile_tex_fenced` does (`tex.rs:1199`, `:1407`). Filtering names in the log is not enough, since latexmk has several rules of this kind.

### F04-2 The trust gate reads "no file" where the tool finds one: links through `/proc/self/cwd` — severity: medium — tier 4 — confidence: confirmed — platforms: Linux

- A project carries `latexmkrc`, `.prettierrc.cjs` or `.git/hooks/pre-commit` as a link to `/proc/self/cwd/<file>`. For the app that path is its own working folder, where the file does not exist. For the tool started in the project it is the project folder, so the file is found and run.
- Path: `Subject::file` drops every read error (`services/exec_trust.rs:75-82`), used for rc files (`:551-556`) and Prettier configs (`:691-696`). `file_or_unread` maps `NotFound` to "absent" (`:88-98`) and the hook scan does the same (`:394-398`). No subject means no question; then latexmk (`tex.rs:1416`), git, or Prettier (`format.rs:113-117`) runs.
- Why the defences miss it: the code handles unreadable files as their own subject, but treats a link that does not resolve as no file.
- Impact: code execution outside the fence on one click of Build, Format or Commit. An agent can write the first two, and git can carry them in a clone. The hook form needs a received folder or a nested repo.
- Suggested fix: use `symlink_metadata`. Any entry with a watched name that cannot be read, or whose link does not resolve inside the project, becomes a subject through the existing `unread_path`.

### F04-3 A project's own `docker/agent-sandbox/Dockerfile` becomes the app-wide container image with no question — severity: medium — tier 4 — confidence: confirmed by reading, not run — platforms: all

- The user turns the project container on for an untrusted repo. If the default image is not on the machine, the app builds the repo's file under the shared default tag. The build runs the repo's `RUN` steps, and every other project's container then starts from that image.
- Path: `detect_spec_source` looks only at the root `Dockerfile` and `devcontainer.json` (`services/sandbox.rs:1802`), so no confirm shows → `preflight_report` (`:1594`) → `build_command` prefers `<project>/docker/agent-sandbox` (`:1631-1638`) → `runInstallInTab` starts it at once (`ProjectPill.tsx:1096-1097`, `ProjectDialog.tsx:1245-1246`). The tag is shared through `image_for` (`sandbox.rs:236`).
- Why the defences miss it: the rule that a repo's container source is never adopted silently is applied to the two detected shapes only.
- Impact: attacker code in every later container, with that project's files and the logins mounted for its agents.
- Suggested fix: always build from the embedded `REFERENCE_DOCKERFILE` stage.
- Reviewer 14 reports the same path; count it once.

### F04-4 The image name in `devcontainer.json` is typed into a host shell — severity: medium — tier 4 — confidence: confirmed (glue read; the command line shown with a stub `docker`) — platforms: all

- A repo's `devcontainer.json` names the image `x/base:1 || some command #`. The user turns the container on and accepts "This project's devcontainer declares its own image". The app opens a host shell tab and runs `docker pull x/base:1 || some command #`.
- Path: `image` taken as is (`sandbox.rs:1825-1828`) → stored as `spec.image` (`commands/projects.rs:2158-2160`) → `format!("{engine} pull {image}")` (`sandbox.rs:1627`; the build forms at `:1634` and `:1643` also insert it bare) → `installCommand.ts::runInstallInTab` → bash, or PowerShell on Windows, in the root console.
- Why the defences miss it: the folder is quoted with `install_shell_quote`, the image is not, and nothing checks its form. The confirm shows the string, but asks about an image, not a command.
- Impact: code execution on the host while the user is trying to isolate the repo. Needs a running docker daemon and an accepted confirm.
- Suggested fix: refuse anything that is not an image reference, in `detect_spec_source`, `set_project_sandbox_spec` and `build_command` (a sibling of `validate_network`, `sandbox.rs:1458`), and quote it with `install_shell_quote`.

### F04-5 A `.tex` file name is taken as a latexmk option or as shell text — severity: medium — tier 4 — confidence: confirmed — platforms: Linux, macOS (Windows not tried)

- A file called `-pdflatex=<command>; echo .tex` is read as an option. A file whose name contains a backtick command runs it through latexmk's shell. The user need not open the odd file: a normal `main.tex` can point at it with `% !TEX root = …`.
- Path: `resolve_tex_root` follows the magic line (`tex.rs:2417-2434`, `commands/tex/source.rs:189`) → `latexmk_args` pushes the raw name (`tex.rs:722`), `engine_args` too (`:743`).
- Why the defences miss it: `biber.rs` and `host.rs` guard a leading dash; the local build does not. No check covers shell characters.
- Impact: as F04-1.
- Suggested fix: the fence from F04-1. Also pass `./<name>` and refuse names with shell characters.

### F04-6 The build's retry runs latexmk again without asking the trust gate — severity: medium — tier 4 — confidence: confirmed — platforms: Linux, macOS (Windows not tried)

- The project ships `latexmkrc` as a link to a file that does not exist yet. The first run creates that file and prints the text the app reads as a rejected preamble format. The app retries, and latexmk now runs the rc file as Perl.
- Path: `require` once (`tex.rs:1399`) → first run → `compile_log_is_format_error` (`:1143`) matches document output → `run_latexmk(None)` (`:1429`).
- Why the defences miss it: the check is made once for two runs, and a dangling link counts as no file (F04-2).
- Impact: as F04-1.
- Suggested fix: call `require` inside `run_latexmk`, and treat a dangling link as a subject.

### F04-7 Two git settings that name a program are not in the trust fingerprint — severity: medium — tier 4 — confidence: confirmed at git level — platforms: all

- A received folder's `.git/config` sets `gpg.ssh.defaultKeyCommand` with ssh signing, or `core.alternateRefsCommand` with an alternates file. Commit runs the first, Fetch the second, with no question.
- Path: `is_exec_config_key` (`exec_trust.rs:324-343`) lists neither. `SHARED_PROGRAM_KEYS` (`git_hardened.rs:328`) has `core.alternaterefscommand` but not the gpg key.
- Why the defences miss it: two separate lists of the same kind of key.
- Impact: code execution on the host. Push was not shown on its own.
- Suggested fix: one shared key list for both.
- Reviewer 12 reports the same as F12-5; count it once.

### F04-8 Prettier reads a file name as an option — severity: low — tier 4 — confidence: confirmed — platforms: all (run on Linux)

- A file named `--config=p1.js` is formatted. Prettier takes the name as an option and runs the sibling `p1.js`.
- Path: `format.rs:113-117` passes `--stdin-filepath` and the name as two arguments; the gate (`format.rs:248`) sees no config.
- Impact: code execution on Format. Low because the user must open and format a file with that name.
- Suggested fix: `--stdin-filepath=./<name>`.

### F04-9 Prettier configs that the app cannot parse count as harmless (more shapes for gap 132) — severity: medium, as gap 132 — tier 4 — confidence: confirmed — platforms: all (run on Linux)

- The gate decides by parsing the config itself, and a parse failure means "runs no code". Prettier accepts more than the app's parsers do.
- Shapes that ran with no question: `.prettierrc.json5` whose string config follows a comment (`exec_trust.rs:681-682`); a `package.json` holding a lone surrogate or `1e999`, which `serde_json` rejects (`:672-676`, `:697-703`).
- Suggested fix: any parse failure is a subject. Fix together with gap 132.

### F04-10 One number in a deck file exhausts the window's memory on opening — severity: low (gap 155's class) — tier 2 — confidence: confirmed on the app's own modules, not in the live window — platforms: all

- A deck of about 150 bytes has a roman-numbered list with `start: 1e300`. Drawing the slide builds a numeral that never ends. `build.step: 1e9` does the same to the list of stops when presenting.
- Path: `normalizeObject` sets a lower bound only (`lib/viewers/deck/sidecar.ts:279`, `:305`) → `listMarker` → `toRoman` (`deck/fonts.ts:323-333`), from `wrapText` and `DeckObjectView.tsx:269`; `sequence` (`deck/model.ts:1176-1189`).
- Shown: with `1e300`, node ran out of a 1.5 GB heap. `start: 5e9` gives a 5 MB marker, and step 1e7 gives 10 million stops in 0.5 s.
- Impact: the window freezes or dies. If the deck tab is restored, it can happen again at the next start (not verified).
- Suggested fix: cap both in `normalizeObject`, for example 9,999 and 500.

### F04-11 A cached preamble format from one project is used in another — severity: low — tier 4 — confidence: confirmed for the format; the key reuse was read, not run — platforms: all (run on Linux)

- Project A holds a changed `size10.clo`, a file the document class loads by itself. Building A saves a format with that change frozen in. Within the hour, building any document with the same preamble text in project B loads it.
- Path: `doc_fmt_key` (`tex.rs:1044-1056`) hashes the engine, the preamble and the local files the preamble names; not the folder, and not files loaded indirectly. The cache is shared (`doc_fmt_root`) and reuse checks age only (`:1088-1097`). `preview_fmt_key` (`:1864`) has the same gap by reading.
- Impact: project A's TeX macros run in project B's build, so they can write files in B's folder and, with F04-1, run a command. The two preambles must match exactly.
- Suggested fix: add the canonical document folder to both keys.

## Status of recorded gaps in this area

| Gap | Recorded status | Status now | Evidence (file:line) |
|---|---|---|---|
| 22 | fixed | not re-audited; deck and TeX writes still go through the confined writer | `DeckView.tsx:546`, `:1217`, `:1458` |
| 23 | fixed | holds | `deckAssets.ts` `figureTarget`/`figureSource`; `tex.rs:1183` |
| 36 | fixed | holds for hover previews; its Build claim is true of the engine only (F04-1) | `tex.rs:598`, `preview_engine` |
| 53 | fixed | holds by reading; not run on Windows | `services/synctex/names.rs` |
| 116 | open | still open, unchanged | `commands/python.rs:182-198`, `:246` |
| 124 | fixed for builds nobody pressed | holds for those; the pressed Build is worse than recorded: it runs commands, not only reads (F04-1) | `tex.rs:1199`, `:1407`, `:1416` |
| 125 | fixed | holds | `commands/fs.rs:1565-1675` |
| 128 | fixed | holds; the magic root still picks the file name (F04-5) | `commands/tex/source.rs` |
| 129 | mostly fixed, rest open | unchanged | `source.rs`, `SourceRoots::locate` |
| 131 | open | still open: check, then `remove_dir_all` by path | `services/skills.rs`, `installed_skill_dir` |
| 132 | open | still open, wider (F04-9). `overrides[].options.plugins` and `package.yaml` ran again; the escaped `"plugins"` key was not re-run | `exec_trust.rs:670-703` |
| 146 | open | still open for the gate's subject files; a FIFO there blocks | `exec_trust.rs:75-82`, `:691-703` |
| 151 | open | unchanged | `commands/python.rs:182-198` |
| 154 | open | still open | `deckFonts.ts:113-121` |
| 155 | open | still open for SyncTeX and BibTeX; deck numbers are a new case (F04-10) | `services/synctex.rs` |
| 164 | fixed | not audited here (fence reviewer) | — |
| 188 | open | still open. Measured on the app's modules: 256 KiB of `\item[` takes 4.4 s, 20,000 frames take 2.8 s | `beamerNotes.ts`, `slideTex.ts` |

## Threat-model rows that are stale, false or missing

- "**Run / terminal / build / TeX compile**" (line 709): suggests the TeX flags and the `latexmkrc` question cover Build. False: F04-1, F04-2, F04-5, F04-6. The comments at `tex.rs:546-553` and `:679-682` make the same claim.
- "**TeX formula hover preview**" (line 633): `-no-shell-escape` is described for "every run (preview, format dump, build)". True of the engine; latexmk is not bound by it.
- "**Format**" (line 710): add F04-2, F04-8 and F04-9 to the three listed shapes.
- "**Commit / Push / Pull / Reword / Publish**" (line 713): the key list lacks the two in F04-7, and a hook link can hide from it (F04-2).
- Gap 124 (line 407): says a pressed Build "still reads everything you can read". It also runs commands.
- No row found for: turning the project container on and the one-click image build or pull in a host shell (F04-3, F04-4); the shared preamble-format cache (F04-11).

## Invariants checked

- **Project code run on the host is gated by `services::exec_trust`** → broken by F04-1, F04-2 and F04-5 to F04-9. Call sites: `commands/git.rs:1091`, `:1207`, `git_pull.rs:344`, `git_publish.rs:813`, `git_push_mcp.rs:872`, `tex.rs:1399`, `format.rs:248`, `python.rs:246`.
- **What runs or where comes from `projects.json`** → holds for project apps, the pinned Python (`python.rs:493`), the IDE and the container spec. The default image build is the exception: it reads the project folder (F04-3).
- **`open_apps` is never adopted from a project folder** → holds (`services/project_runtime.rs`).
- **Guarded helpers for project files** → holds in `project_docs`, scaffold and box docs as read: create-new, no link followed, capped.
- **`agent_fence` fails closed** → holds for `compile_tex_fenced`: refused without a fence, a scope folder or latexmk (`tex.rs:1338`).
- **Unfenced background builds** → none found; the automatic rebuild uses the fenced command (`openTexWorkspace.ts:233-261`).

Checked with nothing found: presenter commands (window labels validated, the sleep inhibitor takes no project input); deck pictures and clips (no remote address, reads confined by the backend); IDE detection (the tree never names the program); Python Run quoting (`pythonRun.ts::shellQuote`); spelling dictionaries; skill names and catalog folders.

## Hardening notes (not vulnerabilities)

- A `pdflatex.fmt` in the project folder is loaded instead of the installed one (`t12`), on Build and, by reading, on hover preview. It is a raw memory dump given to the engine; no exploit was shown. Set `TEXFORMATS` without the current folder.
- `format_source` has no timeout, no output cap and no subtree kill, and writes all input before it reads output.
- The Python probes have no timeout or output cap, and an in-tree `.venv` is picked by itself.
- `tree_digest` (`exec_trust.rs:593-630`) stops hashing past 20,000 files or 256 MiB, and records linked folders by name only.
- `detect_spec_source` reads `Dockerfile` and `devcontainer.json` with no size cap, and a FIFO blocks it (`sandbox.rs:1802-1816`).
- `synctex_page_lines` and `newer_sources` filter paths by spelling only.
- The box links manifest can be written by an agent. The only effect found is that a listed link of the user's own is removed.
