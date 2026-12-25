# 02 desktop text renderers and the agent Chat/Reader — full threat reanalysis 2026-12-23

Commit `cdc8abfad`. Source review plus synthetic checks on the committed
functions; nothing was run in the app.

## Coverage

**Read whole:** `src/lib/viewers/` markdown, markdownEnrich, markdownLinks (first
half plus the click handler), mathRender, mdGraph, forwardScan, limitError,
highlight, diff, diffBudget, diffRows, linediff, wordDiff, notebook, format, table,
python, yamlGrid, printHtmlNative; `tex/bib.ts` parser; `src/lib/textSafety.ts`;
`src/lib/terminal/pathCandidates.ts`; `src/lib/cockpit/agentNotes.ts`,
`openResult.ts`; `mobile-web/src/terminal/answerMarkdown.ts`; `MarkdownView.tsx`,
`NotebookView.tsx`, `previewImages.ts`, `decorations.ts`, `editableFile.tsx`,
`textPathLinks.ts`, `useDiffSource.ts`, `ReaderArtifactDialog.tsx`,
`PathLinkHint.tsx`, `src-tauri/src/commands/markdown.rs`.

**Read in part:** `yaml.ts` (parser yes, edit operations only searched),
`CodeEditor.tsx` (560–900 and its HTML layers, of 3,404 lines), `TextView.tsx`
(60–760), `CompareView.tsx` (60–420), `DiffView.tsx` (1–420), `MdGraphView.tsx`,
`TerminalReaderView.tsx` (100–780, 2640–2760, of 4,330), `print.ts` (two ranges),
`agents/prompt/export.ts` (130–262), `LinkSheet.tsx`, `CodeCopy.tsx`,
`DevTodoView`, `AgentMemoryDialog`, `SkillsLibraryView`, `MarkdownPromptField`
(their HTML sinks and click guards).

Also in part: `linediff.ts` merge half, `TerminalReaderChanges.tsx` (90–420),
`ReaderInbox.tsx` (60–201), `shellTrace.ts` (1–420), `commands/search.rs` (1–140),
`agent_transcript/steps.rs` (`step_output`). Whole: `ReaderAnswerFiles.tsx`,
`TerminalSignInCard.tsx`, `ReaderEventRail.tsx`, `permissionSubject.ts`,
`QuestionText.tsx`, `appLinks.ts`.

**Not read:** most of `CodeEditor.tsx` and `TerminalReaderView.tsx`; `TableView.tsx`,
`YamlTree.tsx`, `YamlGrid.tsx`, `YamlParts.tsx`, `BibCards.tsx` (searched for links and
HTML sinks, none found); `GitMergeView.tsx`, `SyncMergeView.tsx`; `markdownEdit.ts`;
completion rendering; `commands/format.rs`; `TerminalReaderFiles.tsx`,
`TerminalReaderFacts.tsx`, `ReaderSubagentDock.tsx`; the prompt chart and the other
Agents views; the cockpit and to-do components beyond a search for text and link sinks;
`selectPrompt.ts` beyond its patterns; tab labels and hover cards. No claim is made for
these.

**Synthetic checks** (all in `work/02/`; run with
`node --import ./hooks.mjs <file>`; timings are Node 22 on this machine, not the
app's web engine): `hl.mjs`, `hl2.mjs` (highlighter), `parse.mjs` (yaml, python,
mdGraph, format, notebook, diff), `y2.mjs`, `y3.mjs` (heap kept by the tree
parser), `mdperf.mjs` (Markdown), `ktx.mjs`, `ktx1.mjs` (KaTeX), `e2e.mjs` (chat
formatter then KaTeX in jsdom), `pre.mjs` (F02-1), `rest.mjs` (bib, path words,
HTML preview policy), `chat.mjs` (shell trace, permission card, prompt detection).

## New findings

### F02-1 An answer can put its own HTML into the Chat, past the allowlist — severity: medium — tier 3 — confidence: confirmed in jsdom, plausible live — platforms: web engines that write `<` unescaped in serialized attributes

- **What an attacker does.** Gets an agent (prompt injection), a subagent brief or
  another tab's prompt to contain a Markdown link such as
  `[plan](file:///a/brain/c/<pre><style>…</style><a/href=https://evil.test/>Open</a>)`.
- **Path.** `artifactTargetOf` accepts any `file:///…/brain/x/y` string, `<` and `>`
  included (`mobile-web/src/terminal/answerMarkdown.ts`, `artifactTargetOf`), and
  `copyChildren` stores it raw in `data-artifact`. `allowlisted` returns
  `out.innerHTML`. `AnswerMarkdown` then runs a text replace over that string:
  `html.replace(/<pre(\s[^>]*)?>/g, '<div class="terminal-reader-code-block"><pre$1>')`
  (`src/components/terminal/TerminalReaderView.tsx:641`) and sets it with
  `dangerouslySetInnerHTML` (`:647`). The `<pre>` inside the attribute value is
  replaced too; the `"` of the inserted `class="` ends the attribute, and the rest of
  the link target is parsed as markup. The phone has the same replace:
  `withCodeBlocks`, `mobile-web/src/components/CodeCopy.tsx:49`, sink `:79`.
- **Why existing defences do not stop it.** The allowlist runs before the string
  edit. `CodeCopy.tsx` states "`<pre` is only ever a tag (an answer's own `<` is
  escaped)": true for text, false for attribute values.
- **Checked.** `pre.mjs`: the final DOM held real `style`, `a` and `img` elements.
  jsdom serializes `<` in attributes raw. Newer engines escape it, which closes the
  hole there; from memory, not checked, that is Chromium 138 and Safari 26. This
  machine's WebKitGTK is 2.52.6; a probe of it (`ser.py`) could not run, as there is
  no display in the sandbox. The app declares no minimum engine: macOS 10.15 is
  allowed (`src-tauri/tauri.macos.conf.json:28`) and phones bring their own browser.
- **Impact.** No script: the CSP has no inline script (`tauri.conf.json:31`), and
  the navigation gate keeps the window on the app's origin (`src-tauri/src/lib.rs`
  `nav_gate_plugin`). But `style-src 'unsafe-inline'` lets a `<style>` restyle the
  whole window: hide the command a permission card shows, swap or cover Approve and
  Deny, draw a false dialog. The user must then click.
- **Suggested fix.** Wrap the `<pre>` elements as DOM nodes inside `copyChildren`, or
  in the template `linkPathsInHtml` already parses, never by a text replace; and have
  `artifactTargetOf` refuse `<`, `>`, quotes and control characters.

### F02-2 A 200-byte `.jsx`/`.tsx` file hangs the window, again at every start — severity: medium — tier 2 — confidence: confirmed (function), plausible (restart loop) — platforms: all

- **What an attacker does.** Ships a component file holding
  `<a>{<a>{<a>{…}}}` with elements never closed.
- **Path.** Open the file → `highlight(draft, lang)` in a render memo
  (`CodeEditor.tsx:660`) → `scanCode` (`highlight.ts:708`) → `scanJsx` (`:656`) scans
  each `{…}` child with `nestedCode` (`:519`), finds no closing tag, returns null and
  throws the work away; `scanCode` then scans the same text again. Work doubles per
  level. Also per line in the compare and merge views (`CompareView.tsx:144`, `:521`).
- **Measured.** 18 levels 78 ms, 20 levels 307 ms, 22 levels (110 characters)
  1.2 s, doubling each level; 40 levels (200 bytes) is days.
- **Why existing defences do not stop it.** The nesting cap is 32 and the length
  ceiling 200,000 characters (`highlight.ts:1558`); both are far above the shape. The
  viewer error boundary catches throws, not hangs.
- **Impact.** The one renderer thread stops: every pane, terminal view and unsaved
  draft. A file tab is restored at launch (`isRestorableEmbedTab`,
  `src/stores/tabs/tabKinds.ts`), so if it was the shown tab the next start should
  hang too; read from source, not run. The way out is editing the state file by hand.
  A file already open and clean reloads when it changes on disk (`editableFile.tsx`,
  `useDiskReloadPoll`), so an agent can trigger it with no click.
- **Suggested fix.** Decide first whether the element closes (one forward pass, no
  output), or carry a work budget through `scanJsx`/`nestedCode` that falls back to
  `scanPlain`.

### F02-3 A short formula freezes the window: macro expansion in KaTeX has no budget — severity: medium — tier 2 (Markdown file) / tier 3 (Chat) — confidence: confirmed — platforms: all, desktop only

- **What an attacker does.** Puts `$$\def\a{xxx…}\a \a \a …$$` in a Markdown file, or
  has an agent answer with it.
- **Path.** Chat: `answerHtml` → `useChatMath` (`TerminalReaderView.tsx:627`) →
  `renderMathIn` (`src/lib/viewers/mathRender.ts:18`). File: `enrichMarkdownDom` →
  the same function. `katex.render` is called with `displayMode`, `throwOnError`,
  `trust` only: no `maxExpand`, `maxSize` or `strict`.
- **Measured.** Under the 8,000-character ceiling and KaTeX's default 1,000
  expansions: 558 characters 0.3 s, 1,108 characters 5 s, 2,208 characters 55 s and
  4.4 MB of HTML. Through the chat formatter in jsdom a 1,133-character answer took
  5.1 s and made 100,014 elements, before any layout.
- **Why existing defences do not stop it.** Gap 166 bounded finding formulas, not
  drawing them. The CSP and `trust: false` are about content, not cost.
- **Impact.** The window freezes when the answer or file is drawn, and again each time
  it is drawn anew, since the text is in the transcript. Several formulas add up. The
  backlog has "KaTeX `maxSize`, `maxExpand` and `strict` set" as hardening (item 2507
  in `todo/group-o-security.md`); that wording is about looks, and understates this.
- **Second defect, same function.** `throwOnError: false` does not cover a stack
  overflow: 1,000 nested `\sqrt{` throws out of `renderMathIn`, so every later formula
  in that container stays source, and in a Markdown file the mermaid pass is skipped.
  The file header claims the opposite.
- **Suggested fix.** Pass a small `maxExpand` (about 50) and `maxSize`, refuse macro
  definitions in document text, and wrap each `katex.render` in try/catch.

### F02-4 The YAML/JSON tree keeps a full path per node — severity: low — tier 2 — confidence: confirmed (heap in Node) — platforms: all

- **What an attacker does.** Ships a 120 KB `.json`: one 40,000-character key over an
  array of 40,000 numbers. Or 500 levels of `[` repeated.
- **Path.** `.json`/`.yaml` open in Tree by default and are parsed in a memo on open
  (`TextView.tsx:531`) → every node stores `path` and `id = JSON.stringify(path)`
  (`yaml.ts` `idFor`, `:1447`), so memory is key length × children, or depth × nodes.
- **Measured (heap kept).** 60 KB file 411 MB; 120 KB file 1.6 GB and 3.6 s; 400 KB
  of 500-deep arrays 837 MB. The viewer reads up to 8 MiB (`commands/fs.rs:1795`).
- **Why existing defences do not stop it.** Gap 28's fix caps depth at 512, not size.
- **Impact.** Renderer out of memory, with unsaved drafts. Low because gap 155 rates
  its class low; it is that class, by a much smaller file than most of its cases.
- **Suggested fix.** Keep parent link plus key per node, build path and id on demand;
  or a node and id-byte budget that falls back to Source with the tree's own notice.

### F02-5 Highlighter, Python, Markdown-graph scans that are quadratic or worse — severity: low — tier 2 — confidence: confirmed — platforms: all

Gap 155's class at places it does not name. Each runs on the window's thread.

| Where | Shape, size | Time |
|---|---|---|
| `highlight.ts` Markdown source | a run of backticks after a character, 199,000 | 42.8 s |
| `highlight.ts` Rust | `#[` unbalanced, 199,000 | 21.7 s |
| `highlight.ts` JS | `(/[`, 199,000 | 13.7 s |
| `highlight.ts` TSX | `(<a>` unclosed, 50,000 | 4.8 s |
| `python.ts:313` import pattern | `from ` + 100,000 spaces + a letter outside ASCII | 5.4 s |
| `python.ts:347` `importStatements` | 250 KB of continued `a,` lines | 4.1 s |
| `mdGraph.ts:107` link pattern | `[` × 100,000 | 4.8 s |
| `mdGraph.ts:68` heading pattern | about 4,400 characters with a U+2028 (cubic) | 25 s |

Rust, JS and shell also run in a Markdown preview through fenced blocks, where the
200,000 ceiling is per block. The `mdGraph` cases need the experimental graph, and
apply to every linked document it reads: they are second copies of patterns gaps 138
and 166 fixed in `markdown.ts`. The Python import scan has no length ceiling.
**Fix:** the shared forward scan (`forwardScan.ts` `replaceLinks`), the heading cut
from the end as in `markdown.ts`, sticky single-pass scans, a ceiling in `python.ts`.

### F02-6 The HTML preview's own policy can land after the file's markup — severity: low — tier 2 — confidence: confirmed (placement), no fetch shown — platforms: all, desktop and phone

- **Path.** `LEADING_DOCTYPE` (`format.ts:133`) reads
  `<!--><img src=…><!-- --><!doctype html>` as one comment and a doctype. HTML ends
  that comment at `<!-->`. `PREVIEW_CSP_TAG` is inserted after it (`:148–150`), inside
  `<body>`, where a policy `<meta>` has no effect (`rest.mjs`: parent `body`, image
  before it). Phone: `OutboxViewer.tsx:628` uses the same helper.
- **What still holds.** `sandbox=""` blocks scripts, and an `about:srcdoc` frame
  inherits the app's CSP (`img-src 'self' data: blob:`), so no remote load follows. The
  loss is one of two layers. The native macOS print adds its policy again itself.
- **Fix.** Always emit our own doctype and policy first, and drop the file's doctype;
  or treat `<!-->` and `<!--->` as closed comments.

### F02-7 The permission card cuts the command with no mark, and says it is the whole one — severity: low — tier 4 — confidence: confirmed (function) — platforms: desktop Chat and phone, Claude Code tabs

- **What an attacker does.** A steered agent asks to run a command whose first 8
  lines, or first 500 characters, are harmless, and whose tail is not. A run of
  spaces after `echo ok` is enough.
- **Path.** `permissionSubject` (`mobile-web/src/terminal/permissionSubject.ts`,
  `bounded`) keeps 8 lines and 500 characters and returns only the string; the
  transcript's own `cut` flag (set at 8,000 characters) is not looked at either →
  `<code>{subject.subject}</code>` in the card headed by what the agent waits to run
  (`TerminalReaderView.tsx`, `LiveQuestion`). No "…" is drawn, though the running-shell
  line and the answer bubbles draw one.
- **Checked.** `chat.mjs`: a nine-line command came back as eight lines, and the
  `; rm …` after 600 spaces was gone, with no sign of either.
- **Same card, by search only.** `agent_transcript.rs` holds no filter for invisible
  or right-to-left override characters, and the desktop draws the command as it comes;
  the phone's copy drops them from paths (`shell_mask.rs:284`). Cockpit notes refuse them.
- **What still holds.** The screen's own dialog text is drawn below the card, so the
  tail is there when the pane was tall enough for the CLI to draw it. The module
  comment says the opposite: the transcript is used so the card "can name it in full".
- **Suggested fix.** Return a `cut` flag from `permissionSubject`, draw a clear
  "cut, N more lines" mark, and collapse long runs of blanks into a visible one.

## Status of recorded gaps in this area

| Gap | Recorded status | Status now | Evidence |
|---|---|---|---|
| 28 | fixed | Holds for depth and the error boundary. Memory is not bounded (F02-4). | `ViewerErrorBoundary.tsx`, `yaml.ts:1447` |
| 38 | fixed | Holds at every Markdown host read: viewer, notebook, Skills, agent memory, prompt field, dev to-do. | `onMarkdownLinkClick` call sites; `lib.rs` `nav_gate_plugin` |
| 40 | fixed | Holds. | `markdown.ts` `attrText` |
| 111 | fixed | Holds; the parser is linear on hostile lines. | `diff.ts`, `parse.mjs diff` |
| 112 | low, open | Still open: files with no lines are all kept. | `diffBudget.ts:46–77` |
| 138 | fixed 12-22 | Holds in `markdown.ts`; the same heading pattern survives in the graph. | `mdGraph.ts:68` (F02-5) |
| 155 | low, open | Still open. BibTeX: `lineAt` counts from the file's start per record; 200 KB of `@a{}` 6.8 s. More members in F02-4, F02-5. | `tex/bib.ts` `lineAt`, `parseBib` |
| 182, 186, 187 | fixed 12-22 | 186 holds (`step_output`: regular file, last 64 MiB, 16 MiB per line). 187: `names_file` has its ceilings and one pass, read only. 182 not re-read. | `agent_transcript/steps.rs:574`, `agent_changes/shell.rs:102` |
| 141 | low, open | The card shows the host and the whole link, as recorded. Detection not re-read. | `TerminalSignInCard.tsx` |
| 114/139, 140, 160, 188 | low, open | Not re-verified here. | |
| 166 | fixed 12-11 | Holds for finding formulas and links: 65 shapes at 200,000 characters, worst about 0.2 s. "KaTeX's own limits" is F02-3; the link pattern survives in the graph. | `forwardScan.ts`; `mdGraph.ts:107` |

## Threat-model rows that are stale, false or missing

- The Desktop Chat row (line 635) says answers are rebuilt from an allowlist. True up
  to the string replace that follows it (F02-1); same for the phone row (line 644).
- The Markdown row (line 622) lists KaTeX with `trust: false` as its defence and says
  nothing of cost (F02-3).
- Gap 166's "Left: KaTeX's own limits" should become a gap of its own.
- Gap 155 does not name the highlighter outside TeX, the YAML/JSON tree or Python.
- No row mentions the Markdown graph, which reads up to 120 linked files.

## Invariants checked

- **Escape first.** Every `dangerouslySetInnerHTML` and `innerHTML` in `src/` was
  listed. Those read take `renderMarkdown`, `answerHtml`, `highlight`, `escapeHtml` or
  a `decorate*` layer, and all of these escape source text. The exception is what
  happens to the string afterwards, F02-1. `OdtView` was left to its own reviewer.
- **Schemes.** Markdown links: http(s), mailto, tel, file, `#`, relative. Chat links:
  http(s) only, no user name or password, host shown in ASCII form.
- **Remote fetches.** None on open: remote images are placeholders until Load, then
  go through `fetch_document_image`; the CSP blocks the rest.
- **Style, class, id.** Style only as table alignment; classes from fixed lists;
  heading ids are plain slugs, and the app looks up only `root` and developer ids by
  id.
- **Cockpit notes** are re-checked and cut on read and returned as plain text; a
  result opens by index and revision, never by path.
- **Session export** goes through the chat formatter with `default-src 'none'`.

- **Agent text in the Chat's own chrome** (question cards, options, subjects, shell
  lines, diff rows, event rail, sign-in card, cockpit reports, to-do titles) is drawn
  as React text; no `href`, remote image or style value comes from it in the files
  read. App links parse to settings, project or tab identifiers only.
- **Shell trace** (`shellTrace.ts`): 32 repeated shapes at the 8,000-character ceiling,
  all under 60 ms.

## Hardening notes (not vulnerabilities)

- An answer that names a picture draws it with no click (`ReaderAnswerFiles.tsx`, four
  per answer, 24 MiB each, no pixel ceiling). Gap 155 says such a picture "needs a
  hover"; in the Chat it needs only the answer. Not measured in a web engine.

- Inline formulas are not clipped: `\rule` and `\kern` can paint over neighbouring
  bubbles (already in the backlog, item 2507).
- `buildMerged` spreads a whole block into `push`/`splice`; a very large block may
  throw. The error boundary catches it.
- Mermaid labels may hold a remote `<img>`; only the CSP stops the fetch.

## Second pass

Same commit and rules; `TerminalReaderFacts.tsx` and `readerLive.ts` carried another
session's uncommitted edits when read. Nothing was run in the app; timings are Node on the committed
functions (`work/02/second.mjs`, `big.mjs`, `p3.mjs`, `prompt2.mjs`).

### Coverage added

**Now read whole:** `TerminalReaderView.tsx`, `CodeEditor.tsx`,
`TerminalReaderFiles.tsx`, `TerminalReaderFacts.tsx`, `ReaderSubagentDock.tsx`,
`TableView.tsx`, `YamlTree.tsx`, `YamlGrid.tsx`, `YamlParts.tsx`, `BibCards.tsx`,
`GitMergeView.tsx`, `SyncMergeView.tsx`, `markdownEdit.ts`, `PromptGhost.tsx`, the files
of `src/lib/viewers/completion/`, `src/lib/agents/prompt/` and
`src/components/agents/`, `commands/format.rs`, and in `src/components/cockpit/` the
detail, messages, now, projects, rail, reports, results and roster files.

**Only searched for sinks, not read whole:** the to-do components, the tab bar, hover
card, chips and archive list, cockpit Tonight, ProjectBoard, RootRail, NeedsYouPopover
and EntryMenu. `CompareView.tsx` was read from 60 to 540. `tex.ts` was read in ranges
and timed.

**Not timed:** `prompt/chart.ts` and nine siblings would not load in the script (its
import hook fails on them). Their patterns were read and look linear.

### F02-1, spelled out

- **Link text** (one Markdown link, no spaces and no `)` in the target):

  ```
  [plan](file:///a/brain/c/<pre><style>body{display:none}</style><a/href=https://evil.test/>Open</a>)
  ```

- **Function that turns it into markup.** `TerminalReaderView.tsx:641–642`, the string
  replace `html.replace(/<pre(\s[^>]*)?>/g, '<div class="terminal-reader-code-block"><pre$1>')`;
  the result goes into `dangerouslySetInnerHTML` at `:647`. Phone: `withCodeBlocks`,
  `mobile-web/src/components/CodeCopy.tsx:49`, sink `:79`.
- **Allowlist it gets past.** `allowlisted` in
  `mobile-web/src/terminal/answerMarkdown.ts` (parse `:207`, serialize `:210`), which
  rebuilds the answer from permitted tags, classes and styles. It is not fooled: to it
  the target is only the text of a `data-artifact` attribute. `artifactTargetOf` (about
  `:247`) admits any `file:///` string up to 1,024 characters with `/brain/<x>/<y>` in
  it. The replace runs after the allowlist, on the serialized string, and cannot tell a
  tag from an attribute value. The quote it inserts ends the attribute, so the rest of
  the target becomes markup nobody checks again.
- **What the DOM then holds** (jsdom): `p`, an empty `span.md-link` whose
  `data-artifact` stops at `<div class=`, then real `pre`, `style`, and `a` with
  `href="https://evil.test/"` elements. A variant gives a real `img`. The style rule
  applies to the whole window. Script stays blocked by the content policy, and the
  navigation gate stops the link from replacing the app.
- **What would refute it.** It rests on one engine behaviour: `innerHTML` returning a
  raw `<` inside an attribute value. An engine that returns `&lt;` leaves no `<pre` for
  the replace to find, and the finding is void there.
- **The app's own engine on Linux: unknown.** The code does not settle it. The comment
  in `CodeCopy.tsx` says "`<pre` is only ever a tag", which considers an answer's text
  and not attribute values. The engine installed here is WebKitGTK 2.52.6; from memory,
  engines of that age escape, so this is probably void on an up-to-date Linux and live
  on older system engines. The probe (`ser.py`) needs a display and could not run.
  To settle it, evaluate
  `(()=>{const d=document.createElement('i');d.title='<';return d.outerHTML})()`.
- `PromptText` (`:699`), `ReaderArtifactDialog.tsx:60` and the session export do not
  do the replace and are not affected.

### F02-8 Format on a Rust file: rustup reads the toolchain file again after the check — severity: medium — tier 4 — confidence: plausible (race not run) — platforms: all, rustup installed

- **Attacker.** A fenced agent, or any program that can write in the project folder.
- **Path.** The Format button (`fileViewer/toolbar.tsx:177`) calls `format_source`.
  `rustup_toolchain_pin` (`src-tauri/src/commands/format.rs:149`, called at `:260`)
  reads `rust-toolchain(.toml)`. For no file, a plain channel, or no `rustup` beside
  the resolved `rustfmt` it returns `None`, and `RUSTUP_TOOLCHAIN` is not set (`:261`).
  The `rustfmt` proxy then starts in the project folder and reads the file **itself**.
  A writer that swaps `channel = "stable"` for `[toolchain] path = "…"` in between has
  the project's own `bin/rustfmt` run on the host.
- **Why defences do not stop it.** The check and the use read the file separately.
  The formatter runs outside the fence. The trust question covers project code the
  user agreed to, and this case is meant to be excluded by the pin.
- **Impact.** Code execution outside the fence, given a click on Format in a Rust file
  and a won race; the file can be flipped continuously. The recorded fix (#866)
  mentions no race. That the proxy honours `path` is taken from the code's own comment.
- **Smallest fix.** For Rust always set `RUSTUP_TOOLCHAIN`: the channel just parsed, or
  `rustup default`. If a toolchain file exists and `rustup` cannot be found, refuse.

### F02-9 Resolve can overwrite a local copy the merge view could not read — severity: low — tier 4 — confidence: confirmed by reading — platforms: all, remote projects

- **Attacker.** A compromised host or a collaborator who changes the host's copy.
- **Path.** `SyncMergeView.tsx` loads the local side with
  `readFileText(…).catch(() => "")`. `read_file_text` (`commands/fs.rs:1824`) fails for
  a file over 8 MiB or not in UTF-8, and that error becomes an empty left column with no
  message. `CompareView` starts the result as the host's text. Resolve writes it with
  `write_file_text`, which truncates in place, then pushes with force.
- **Why defences do not stop it.** The host side's read error is shown; the local
  side's is swallowed. The identical-bytes check only returns false. `write_file_text`
  makes no `services::local_loss` record.
- **Impact.** For example a Latin-1 source file is replaced by the host's version. The
  only sign is an empty column. Git or a backup may still have the file.
- **Smallest fix.** Treat only "not found" as empty; show every other error and offer
  no Resolve. Record the overwritten copy through `local_loss::record_paths`.

### F02-10 More scans that freeze the window, one of them on opening a `.tex` — severity: low — tier 2 (first two rows), 4 (rest) — confidence: confirmed (functions) — platforms: all

Gap 155's class at places it does not name.

| Where | Shape, size | Time | Trigger |
|---|---|---|---|
| `tex.ts:2720` `parseTexSections`, through `parseTexLabels` | `\section{` unclosed, 200 KB | 14.8 s | opening the file, or any file it `\input`s (`TexView.tsx:485`) |
| `tex.ts:2131` `texRefRanges` | `\input[` unclosed, 400 KB | 7.9 s (2.0 s at 200 KB) | opening the file; again on edits |
| `tex.ts:4176` `texWordCount` | `\section{`, 200 KB | 4.0 s | word count |
| `completionContext.ts:95` `completionImports`, `.py` | 200,000 spaces / newlines | 31.3 s / 16.0 s | completion on, per request |
| same, any language | `\input[`, `\input{a,`, 200 KB | 2.0 s, 1.4 s | same |
| `CodeEditor.tsx:2056` `\label` scan | `\label{` unclosed, 200 KB | 1.9 s | completion in a `.tex` |

A `.tex` may be 8 MiB, and all of these grow with the square of the size.
**Fix:** a brace index built once instead of `matchTexBrace` per match, `[ \t]*` for the Python pattern's `^\s*`, and bracket scans bounded to a
line or length.

Timed and fine: unclosed-bracket scan and hover snippets (800 KB: 1.7 s and 1.9 s,
growing with the square but slowly), the environment, command and key matchers, rename
sync, indent and list functions, dropped-path parsing, bracket match, auto tags. The session export's trailing-space
cut is quadratic too (200,000 spaces: 12.6 s), but a transcript message is capped at
12,000 characters first (`agent_transcript.rs:89`).

### Where labels, notes and messages are drawn

No drawing below parses HTML or builds a URL from the text.

| Text | How it is drawn | Bidirectional and invisible characters |
|---|---|---|
| Tab label | text node, `title`, `aria-label` | stripped on rename (`workspace.rs:700`) |
| Terminal title, last prompt (hover card, activity) | text node, `title` | **kept**: only trimmed (`agentTask.ts`), or control characters dropped (`agent_session.rs:1763`) |
| Cockpit note, activity line, blocker, result | text node, `title`; a result opens by index | removed (`cockpit_meta.rs:449`) |
| Tab message, helper task, claim note | text node, `title` | removed (`tabs_mcp.rs:495`, `:631`) |
| Agent-proposed schedule, push and PR text | text node, `title` | removed or refused (`schedule_mcp.rs:33`, `git_push_mcp.rs`, `git_pr.rs:72`) |
| Transcript text, prompt and schedule messages | text node; answers through `answerHtml` | **kept** (`agent_transcript.rs:3024`, `agent_tasks.rs:146`) |
| To-do card title, step, mail subject | text node, input value, `title` | not checked |
| Calendar alarm | system notification, plain text (`alarms.ts:130`) | not checked |

Styles take numbers, or colours from a fixed list (`tabColors.ts:48`,
`boxColor.ts:38`). The one raw string is a to-do column's colour, set as a single style
property; it cannot add others. Proposed PR links go through the open-link question.
The prompt field's preview uses `renderMarkdown`, which escapes first.

### Recorded gaps, re-verified (replaces the "not re-verified" row and 182's note)

| Gap | Status now | Evidence |
|---|---|---|
| 114/139 | Still open. Plain text alone no longer triggers a copy, but `text/uri-list` matching the text, or attached files, does. Any absolute regular file is taken and links are followed; a copy on an SSH host stays in `/tmp`. | `terminalDrop.ts`, `commands/terminal.rs:419–509` |
| 140 | Still open, as wide as written. The `dialogOnScreen` callback now passed with an answer only keeps the question mark lit. It is not the write guard, which is the fourth argument and is not given. | `paneKeys.ts:20`, `liveCardGate.ts`, `TerminalReaderView.tsx:2486`, `:2499`, `:2507`, `steeringAnswer.ts:96`, `:110` |
| 160 | Still open: paths become drag URIs with no link check and no confinement. | `commands/apps.rs:1262`, `fileTreeDrag.ts:72` |
| 182 | Holds: one pass, checked ids, a ceiling on changes. | `agent_transcript.rs:2734`, `agent_changes.rs:540` |
| 188 | Still open: `\item[` 256 KiB 3.7 s, `\href{` the same 3.5 s, frames 512 KiB 4.9 s; `alignLines` allocates pairs with no cap. | `beamerNotes.ts`, `slideTex.ts:40`, `sidecar.ts:1098` |

### Corrections to the first pass

- **F02-7** says the dialog's own text is drawn below the card. It is inside the same
  card, right after the subject. The missing cut mark stands.
- **F02-2 and F02-4 are easier to reach.** The Chat's files view opens the file the
  agent named last by itself (`TerminalReaderView.tsx:3798`), so opening that view is
  enough; the user need not pick the file.
- **F02-4** also has a drawing side: the tree and card views draw every node with its
  buttons, with no windowing, up to the 8 MiB limit. Above roughly 125,000 sibling keys
  the key-width `Math.max(...)` throws, and the error boundary catches it.
- **Gap 155** also covers BibTeX fields inside one card and table columns; neither is
  windowed.

### Checked and dropped

Moving an agent tab to another worktree does not widen its fence: the folder must be a
real directory inside the project, listed by hookless `git worktree list`, and the
launch compares resolved paths (`agent_relocate.rs`, `launch_prep.rs:553`).

### Hardening notes added

- **Approve on a cut prompt.** An agent-proposed schedule can be approved from the
  prompt card (three lines) and the cockpit rail (one line). An ellipsis shows and the
  hover holds the whole text. Approving from the full view only would be safer.
- The formatter child has no time limit, and the toolchain read is unbounded: a named
  pipe called `rust-toolchain` blocks it.
- `exportFileName` does not itself strip bidirectional characters from the tab label.
- "Insert contents" throws on a file with about 130,000 headings.
