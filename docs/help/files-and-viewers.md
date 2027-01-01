---
id: files-and-viewers
title: Files, viewers and editing
keywords: [file, viewer, editor, open, code, markdown, yaml, json, bibtex, csv, table, image, notebook, spreadsheet, sqlite, html, svg, audio, video, autocomplete, spell check, autosave, python, run, debug, copilot, remarks, share, teams, drag out, clipboard, copy file]
related: [pdf-and-markup, latex-and-presenter, tabs-and-panels, local-models, git]
---

Tabtivity opens most project files in its own viewers, inside a tab of the
current project. Types it has no viewer for open in your system's default app.

## Open a file

- **Double-click** a file in the file panel, or **drag** it onto a subwindow's
  tab bar to open it in that pane. The viewer is chosen by the file's
  extension.
- The file panel's context menu also has **Open with** (another app) and
  copy path, reveal, rename, delete and properties.
- A hit in the file panel's search (the 🔍 in the Files view) jumps straight
  to that line in the viewer, and the line is banded briefly so you can find
  it. In a terminal, Ctrl+click on a path shows it in the Files tree.

## Folder sizes

The file panel shows each folder's total size, with the part git ignores on
hover. Sizes are measured when a folder is listed and then kept: going back to
a folder within five minutes (or reopening the panel) shows the sizes measured
before, without measuring again. The refresh button always measures afresh.

## Project docs

The project root's standard files (`AGENTS.md`, `README.md`, `.gitignore`, …)
sit in a **Project docs** group; the header shows how many of the default docs
exist and how many are still untouched templates. Turn the grouping off with
**Separate project docs section** in the project's settings.

- A doc still holding the text Tabtivity wrote shows a **template** pill and is
  dimmed; an edited one looks like any file.
- A doc that is missing but can be made shows as a ghost row such as
  `+ TODO.md`. Click it to create that one file from its template and open it
  (on the phone: its menu → **Create**). Nothing is ever overwritten.
- An old `CLAUDE.md` or `GEMINI.md` nests under `AGENTS.md` with a **pointer**
  pill; new projects do not get them.
- **Agent memory (n)** lists what Claude Code and Codex remember about the
  project. It opens read-only in a preview; the CLIs maintain those files.
- The amber **no scaffold** tag on a project means a default doc is missing;
  click it to see which and to **Repair**.

## Share a file with another app

To send a project file to Teams, mail, a browser upload or a file manager:

- **Drag it out of the window.** Drag the file from the file panel and drop it
  in the other app. Hold **⇧ Shift** while leaving the window to keep it in
  Tabtivity instead (a new window, or dock it into a popout). The drag's label
  shows which one a drop will do. Host files of a remote project can't leave
  this way; use **Download to…** first.
- **Copy and paste.** The file panel's context menu **Copy** also puts the
  file on the system clipboard: paste it into the other app's message box or
  upload field. Pasting into a web page depends on the browser; dragging
  always works.
- **Into another project.** The file panel's context menu **Send to project…**
  copies a file or folder of a local tree into a project and folder you choose. A remote-only
  project receives it over SFTP onto its host; a name already there gets a
  number (`name (2)`) and nothing is overwritten. While it copies, a bar shows
  how much is done. **Stop** ends the copy and removes what was copied so far; closing
  the window does not stop it.
- **On the phone**, every file you open (sent to the phone, project files,
  the files library) has **Share…**, which offers the phone's other apps.
- Which external app opens a type you have no viewer for: **Settings →
  Workspace & apps → File Type Apps** (per type), and per project in the
  project's settings. Otherwise your system's default app is used.

Every viewer remembers where you were: scroll position, PDF and image zoom and
image pan come back when you reopen the file or restart Tabtivity.

## Which viewer opens what

| Viewer | Files | What you can do |
|---|---|---|
| Text / code | `.txt`, `.py`, `.ts`, `.rs`, `.cpp`, `.toml` and many more, plus `Dockerfile` and similar | Edit with syntax highlighting, find, find and replace, save |
| Markdown | `.md`, `.markdown`, `.mdx` | Rendered preview with an Edit/Preview toggle; `mermaid` diagrams and `$…$` math; links to local files open them (a link to a folder opens it in a Files tab), and so do file paths written in the text; the HTML a README uses (tables, centred blocks, `<details>`, sized images) is drawn as on GitHub, without styles or scripts, and comments are hidden |
| YAML / JSON | `.yaml`, `.yml`, `.json` | Edit as a tree (Tree/Source toggle) |
| BibTeX | `.bib`, `.bibtex` | One card per entry, editable fields, filter, duplicate keys flagged |
| LaTeX | `.tex` | A workspace tab per document — see `latex-and-presenter` |
| PDF | `.pdf` | Zoom, find, contents, arrange pages, black out text, mark up, print — see `pdf-and-markup` |
| Presentation deck | `.tabdeck.json` | Slides over a PDF or LaTeX base (experimental); older `.eldeck.json` decks still open |
| Images | `.png`, `.jpg`, `.webp`, `.bmp`, … | Zoom to the cursor, pan, **✎ Annotate**, **Mark up** |
| Animated GIF | `.gif` | Play/pause, step frames, scrub, speed, loop |
| Table | `.csv`, `.tsv` | Edit cells and headers, add/delete rows, filter, sort, resize columns |
| Jupyter notebook | `.ipynb` | Read-only: cells and their outputs |
| Diff / patch | `.diff`, `.patch` | Coloured additions and deletions, word-level highlights within a changed line, **Unified** or **Split** layout (remembered), folded unchanged stretches, next/previous-change keys (N / P, or F7 / Shift+F7), a file index where each file folds, and a refresh button. The agent's **Diffs** view uses the same viewer |
| TensorBoard | `events.out.tfevents.*` files, or a folder of them | Training curves (scalars) drawn by Tabtivity itself, one chart per tag, with smoothing and a tag filter; refreshes while a run writes. No TensorBoard server needed |
| OpenDocument text | `.odt` | Read-only |
| Spreadsheet | `.xlsx`, `.xls`, `.xlsm` | Read-only grid with a sheet picker, sort and filter |
| SQLite | `.db`, `.sqlite`, `.sqlite3` | Read-only table list and rows |
| HTML / SVG | `.html`, `.htm`, `.svg` | Edit the source beside a preview that runs no scripts |
| Audio / video | `.mp3`, `.mp4`, `.webm`, `.wav`, … | Built-in player |
| 3D model | `.stl`, `.obj`, `.ply`, `.glb`, `.3mf` | Orbit, zoom and pan; **Fit**; Smooth, Flat or Wireframe; an **Up: Z / Y** switch (STL, PLY and 3MF start Z-up, OBJ and GLB Y-up); **Cut** along X, Y or Z with a slider and Flip; **Measure** two points on the surface (Escape clears it); the size and triangle count. Reloads in place, keeping the camera, mode and cut, once the file has stopped changing on disk; a model that took over a second to open is not re-read on its own: a short notice with **Reload** appears instead; a changed file that cannot be read leaves the previous model with a short notice. **Mark up** freezes the view as a picture to mark (below). A 3MF from a slicer shows its plate as built, objects placed and mirrored halves included, in the colours the file gives its materials (painted colours and slicer settings are not read). Drawn on your graphics card; no unit is assumed (most STL and 3MF files are millimetres). A GLB with Draco, meshopt or KTX2 compression, a model past 5 million triangles, or a machine without WebGL shows a message with **Open externally** |

**Mark up a 3D model.** The 3D viewer's **Mark up** (beside Measure, in
projects with an agent tab to send to) freezes the view you are looking at as a
picture and marks it with the same strip as a PDF or a picture: pen, boxes,
notes and stamps. Orbiting and the model buttons wait until you leave Mark up,
which gives the live model back as it was. **Send to agent** sends the picture
with your marks, the model file and the camera (where it looks from, the up
axis, the mode and the cut) in plain words. Once a markup holds a mark its view
is locked: opening Mark up again restores that exact view, so the marks stay on
what they were drawn on. A model that changes on disk is read again under the
marks. The picture is drawn again on each device, so colours can differ a
little between the desktop and the phone, and the model file is never uploaded
for it (a model larger than a PDF markup takes still works). The Markups list,
the pen beside the file in the Files tree and the cockpit open a model straight
into Mark up.

Word, PowerPoint and other office files (`.docx`, `.pptx`, `.ods`, …) open in
their external app.

## The text editor

- **Ctrl+S** saves, **Ctrl+Z** / **Ctrl+Shift+Z** undo and redo, **Ctrl+F**
  finds, **Ctrl+R** finds and replaces (with a case toggle), Tab / Shift+Tab
  indent. In the find box, **Tab** / **Shift+Tab** step through the matches and
  **Enter** closes the box with the cursor at the current match. Back in the
  text, **F3** / **Shift+F3** jump to the next / previous match of the last
  search. Lines you have changed but not saved are marked in the gutter.
- If the file changes on disk (an agent edited it), a banner offers to reload
  it; nothing you typed is thrown away without asking.
- In a `.py` file, **Ctrl+click** a name to go to its definition, also into
  libraries installed in the project's own virtual environment. Only names
  that resolve are underlined; an environment outside the project (conda,
  pyenv, the system Python) and a compiled module without source stay plain.
- A file path written in a file's text (`docs/plan.md`, `src/a.ts:120`,
  `../notes.txt`, a folder) is a link when it exists in that file's folder or
  its project: **Ctrl+click** it in the editor, or just click it in the
  Markdown preview, to open it in a tab beside this one, at the line it names
  (a folder opens in a Files tab). Only files a built-in viewer shows are
  linked, and a file read straight from a remote host gets no path links.
- Closing a tab with unsaved edits (autosave off) asks whether to save.
- **A−** / **A+** in the header (or Ctrl + / Ctrl − and Ctrl+0) change the text
  size for that file type; the Markdown preview follows.
- **Autosave edits** is a switch in the project's settings under **Native
  Viewers**.

## Editing YAML, JSON, BibTeX and tables safely

The tree, card and table editors change the file's own text, not a
re-formatted copy: comments, quoting, key order, alignment and line endings
survive an edit. Where a construct cannot be rewritten safely (a YAML anchor or
merge key, a BibTeX `@string` macro or `#` concatenation) the editor shows it
read-only instead of guessing. **Source** always opens the full text editor.

## Annotating images

Choose **✎ Annotate** in the image viewer. Drag to draw with the pen, highlight
an area, or add rectangles, ellipses, lines and arrows. Hold Shift for squares,
circles or lines and arrows at 45° intervals. Click to place text or numbered
pins. Use **+** to work on details, scroll to move around and click the zoom
percentage to fit the image again.

Choose **Select and move** to drag a mark, change its colour or size, edit
text, or press Delete to remove it. Undo (Ctrl/Cmd+Z) and redo (Ctrl/Cmd+Shift+Z)
also work after Clear. Saving flattens the marks into a full-resolution PNG
copy (`<name>-annotated.png`), or overwrites a `.png` if you choose.

**Mark up**, beside it, works as on a PDF: draw on the picture, then **Send to agent**
to send it to an agent tab of the project (see `pdf-and-markup`). It is absent
where there is nothing to send to, such as remote projects and popouts. The
strip says where the marks go while none are drawn, takes a short message that
rides along, and **Marks** lists every mark by page and by round sent. A typed
note is an object: click it to select, drag to move, click again to edit it
where it is drawn.
The agent panel's **Rounds** list keeps every round sent while the file is open, each with its mark count, how it ended and its own **Undo** (newest first; a round sent while the one before was still under way is undone together with it).

## Autocomplete and spell check

Both are **off by default** and are switched per tab from the editor's header;
the defaults per file type are in the project's settings under **Native
Viewers**.

- **Autocomplete** (Ctrl+Space) asks a local Ollama model for one completion;
  **Tab** accepts it, **Ctrl+→** takes one word, **Esc** dismisses it. In the
  toolbar, **Auto** asks after a typing pause at the end of a line and
  **On request** only on Ctrl+Space; a delay menu sets how long that pause
  lasts. The bar names the model that answers, and offers **Load** when it is
  not loaded. Pick how long a completion should be:
  Sentence, Block or Scope. Nothing leaves this computer, and if Ollama is not
  running it simply does nothing. Set up Ollama and pick the model in
  `local-models`.
- **GitHub Copilot** can be a second provider for code files: switch on
  **GitHub Copilot autocomplete** in **Settings → System → Experimental**, then
  let one project opt in. Copilot is a cloud service, so the code you edit in
  that project leaves the computer; its language server runs sandboxed and
  read-only in that project only.
- **Spell check** uses Hunspell dictionaries on this computer and skips code
  and TeX commands. While it is on, the header shows the language; **＋
  Language** downloads another dictionary and switches to it. Words you add go
  into your personal dictionary.

## Python run and debug

Experimental: switch on **Python Run/Debug in the code viewer** in **Settings →
System → Experimental**. A `.py` file with a `__main__` guard then gets a ▶
button: run it, or debug it with breakpoints and `pdb`. It uses the interpreter
Tabtivity ranks first for the project (the project's virtual environment
before the others).

## More experimental viewer features

In **Settings → System → Experimental**:

- **Markdown link graph** adds a Graph mode to the Markdown viewer: a map of
  the files a document links to. Click a node to open that file.
- **Project file remarks** lets you attach review notes to project files, kept
  in a git-friendly `REMARKS.md`.

## Remote projects

On a remote (SSH) project the viewers read and write the files on the host
through the SSH connection, with no mount. Large or binary files may take a
moment to arrive. See `remote-projects`.
