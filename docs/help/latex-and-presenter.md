---
id: latex-and-presenter
title: LaTeX workspaces and the deck presenter
keywords: [latex, tex, compile, latexmk, synctex, bibtex, beamer, overlay, preview, structure, presenter, presentation, deck, slides, speaker notes, tabdeck, eldeck, second screen, move to other monitor, screen sharing, hide windows, curtain, animation, animate, build steps, transition, overlays, step by step, frame, slide objects, arrow, gif]
related: [pdf-and-markup, files-and-viewers, keyboard]
---

A `.tex` file opens as a **workspace** for its whole document, and a PDF can
become a slide deck you present from Tabtivity.

## The TeX workspace

Opening any `.tex` file of a document opens one workspace tab for that
document (opening another of its files switches inside the same tab):

- The **Structure** sidebar lists the main file's `\input` / `\include`
  children and its graphics; click one to show it in the centre. Hide or show
  the sidebar from its header.
- **New file** creates a `.tex` file (relative to the main file's folder, for
  example `chapters/intro`) and adds the `\input` line for it.
- **Back** and **Up** move between the files you came through, back to the
  main document.
- `\ref` and `\cite` complete from the document's `\label`s and the `.bib`
  entries it uses.
- Typing `\` and a letter offers commands, and `\begin{` offers
  environments, including the ones the document defines itself. The list
  puts what you use most first, and most of all what you use in the same
  place: inside the same environment, or in math versus text. It learns this
  from this document and your other LaTeX documents, so a list offers `\item`
  first, a figure `\caption`, a formula your math commands.
- **Ctrl+Click** on an `\input{…}`-style command opens that file, with no
  compile needed.

## Compiling

**Compile ▸** (or **Ctrl+Shift+B**) builds the PDF with the LaTeX engine
found on your `PATH`; if none is installed, the workspace says so. Install
TeX Live, MiKTeX or MacTeX first. Without `latexmk`, a biblatex document is
built with `biber` if you have it; if not, the viewer says to install both
(`tlmgr install latexmk biber`). A compile always rebuilds, even when latexmk
thinks nothing changed. **Compiler options** set the output folder and
extra flags. In the file panel, a `.tex` file's menu has **Compile PDF** and
**Compile & View PDF**.

Errors and warnings from the last build show in the workspace; click to jump
to the line. LaTeX shell-escape stays off unless a `latexmkrc` turns it on, and
Tabtivity asks you before it runs a project's `latexmkrc` the first time (and
again when it changes).

The compiled PDF opens as **its own tab**, coupled to the source: put it in
another pane, or pop that pane out to a second screen.

## Jumping between source and PDF (SyncTeX)

- **Ctrl+Click** in the source (outside an `\input` path) shows that spot in
  the PDF (**Cmd+Click** on macOS).
- **Ctrl+Click** in the PDF jumps to the source line that produced it, and
  puts the caret on the word you clicked when that word is found once in the
  paragraph there (otherwise it lands on the line).
- **Ctrl+Click** inside a formula puts the caret on that letter, digit or
  command (`\alpha`, `\sum`), on its own line of an `equation` or `align`.
  An equation number goes to the end of its row.

This works across tiled and popped-out panes, and inside an agent tab's
**Data** view: there Compile, **Open PDF** and both Ctrl+Clicks switch the
Data view between the source and its PDF instead of opening tabs (unsaved
source edits are saved first).

Both directions need the SyncTeX data a
compile from Tabtivity writes beside the PDF. If the PDF is older or newer
than that data, or the source changed since the last compile, Tabtivity tells
you and offers **Recompile**.
A PDF built into the output folder in an earlier session is found again, and a
PDF open in the root console offers **Recompile** too. On a remote project’s
**Remote** side, connect to SSH and compile on the host. Both jumps use the
map beside the host PDF without copying it to your local mirror.

## Previews and Beamer

Two switches in the project's settings: a **typeset preview** of the
formula or snippet under the pointer, and **Beamer** overlay controls. With
**Beamer** on, a bar wraps the selection in `\only`, `\uncover` or `\alert`
with a slide number, or stamps an overlay on every `\item` of the selected
lines.

## The deck presenter (experimental)

Switch on **Deck presenter** in **Settings → System → Experimental**. Then:

- A PDF's toolbar has **Present**: it opens the PDF as a deck
  (`<name>.tabdeck.json` beside it) with editable layers on top — text, shapes,
  icons, images and TeX figures — without changing the PDF. A deck made by an
  older version (`<name>.eldeck.json`) still opens, and keeps its name.
- **New Presentation** in the file panel starts a deck from a starter LaTeX
  file.
- **Builds** give objects steps (appear, fade in, rise, scale, wipe, draw);
  **Transition** sets how a slide leaves (cut, fade, push or wipe) and plays
  the new page over the old one, so a fade is a crossfade; **Animation after
  this slide** plays a GIF or a video between slides; one that waits for you
  loops meanwhile, or, with **Loop** off, plays once and stays on its last
  frame. The clip plays in the slide's own box and crossfades in over the
  slide before it and out into the next one. A Beamer frame's overlay pages
  (`\pause`, `\only<2>`, `\uncover<3->` …) count as steps of one slide while
  you present. Writing all of this by hand: see "Animations in the deck file"
  below.
- **Play** in the deck's **Animate** mode plays the current slide's animation
  where you edit it: its build steps one after another, the rest of its
  Beamer frame, the GIF or video after it, and the transition into the next slide,
  exactly as the talk shows them. Stop (or Esc) ends it early.
- **Animations in the slide rail.** A GIF or video between two slides is its
  own framed row in the deck's slide rail, under the slide it plays after.
  Click the row for its settings (its slide, in **Animate**); the ✕ on it
  removes the animation. To put an animation after a slide, drag a GIF or a
  video onto that slide's thumbnail, from the file tree or from your system's
  file manager; the thumbnail shows "Plays after this slide" while you hold it
  there. A slide that already has one keeps its settings and gets the new
  file. Drag an animation's row onto another slide to move it; two animations
  change places. The file must be inside the project.
- **All animations.** In the deck's **Animate** mode, the switch beside the
  mode buttons changes between **This slide** and **All animations**. All
  animations puts a table in the stage's place, one row per slide: its
  thumbnail and number, its build steps and the GIFs on it, the transition it
  leaves with, and the GIF or video that plays after it. Click a row to see
  that slide's settings in the Animate panel on the right. Ctrl-click or
  Shift-click selects several rows (or **Select all**); a transition you then
  set on one of them goes to all. The animation after a slide is the same row
  as in the slide rail: drag it to another slide, remove it with ✕, and
  choose beside it how it ends. **+ Add a GIF or video…** on a slide without
  one opens the file picker, and a file dropped on a row becomes that slide's
  animation. The ▶ at the end of a row plays that slide's animation and comes
  back to the table.
- A **video** between two slides (MP4, M4V, WebM, MOV, MKV or OGV) is added the
  same way as a GIF: **Add a GIF or video…**. MP4 with H.264 video and AAC
  sound plays on Linux (it needs GStreamer's libav plugin), Windows and macOS;
  WebM is the second choice. In Animate you choose the **poster frame** (the
  still the PDF export and a video that cannot play show), an optional
  **Start** and **End** to play only part of the clip, and **Play sound**. A
  video plays silent unless Play sound is on. In the talk, press **M** (or the
  speaker button in the bar, shown only on a video) to turn its sound on or
  off for that stop; with an audience window open the sound plays there only.
  The whole file is read into memory shortly before its slide (up to 256 MB), so
  keep clips small. A video that cannot play never stops the talk: the room
  sees the poster still (or the file's name), a clip that ends by itself moves
  on after 3 seconds, and the slide list marks it.
- In the slide list, the pages of one Beamer frame are drawn together in one
  frame colour with a step badge (`2/4`). On such a page, **Animate** says
  which step it is and offers **Use for all steps of this frame**: the
  transition you chose goes onto every page of the frame except the last,
  whose transition is how the frame is left. One Ctrl+Z undoes it.
- **Animations in the speaker view.** A PDF page cannot move, so the speaker
  view marks what will: "Animated GIF on this slide", "Animation after this
  slide" with the clip's file name, "Next press plays the animation" once the
  next press starts the clip, and "Playing animation" while it runs. A next
  slide with a GIF on it wears a GIF badge in the preview. When the next
  press plays an animation, the preview plays that animation itself, silent
  and looping, under "▶ Next · animation" in the app's second accent colour,
  framed in that colour with an "Animation" tag and a "GIF plays first" or
  "Video plays first" badge; a small still of the slide the talk lands on
  sits under it ("then slide n"). The playing animation sits in the same
  frame with the same tag. The frame
  is yours alone: it shows while the notes column is open or the audience view
  is on its own screen, never on the projector. While the deck's PDF is still
  loading, the slides say **Loading slides…**; a big PDF can take a few
  seconds.
- **Speaker notes** are shown only in the presenter view. Type them in the
  deck's **Notes** mode, or click **Import notes from LaTeX** there to copy
  the Beamer `\note{…}` lines of the deck's source onto the slides their
  frames produced. Overlay specs count: `\note<2>{…}` lands on the frame's
  second slide only, and a `\note` placed after a frame goes on its last
  slide. Slides are matched through the last build's SyncTeX map, so
  recompile first if you changed the source; frames in an `\input` file are
  not matched. Replacing notes you typed asks first, and Ctrl+Z undoes the
  import.
- Step through the slides with **‹ ›** in the deck's toolbar (it shows the
  slide number), Page Up / Page Down, Home / End, or the arrow keys while
  nothing on the slide is selected.
- **Edit a slide's LaTeX beside it**: in the deck's **TeX** mode, a slide
  whose PDF was compiled from a `.tex` shows its `\begin{frame} … \end{frame}`
  on top of the panel, with the file and lines it comes from — also when the
  frame sits in an `\input` file. **Save & rebuild** (Ctrl+S) writes the frame
  back and recompiles the presentation; the slide reloads and keeps its
  layers. If the file changed in another tab meanwhile, nothing is written and
  your edit stays. **Open in editor** opens the file at that frame in the full
  TeX editor. A slide is found through the last build's SyncTeX map, so a PDF
  imported without one shows no source.
- **Present** opens the talk in a window of its own beside the deck, so you
  can keep editing the project while it runs: an edit you make in the deck
  reaches the running talk, and the audience screen, within a moment. Press
  **F11** (macOS: **⌃⌘F**) in that window to make it fullscreen. Present also opens a second
  window for the audience, the slides fullscreen on a second display when
  there is one, while the first window keeps your speaker notes and a timer.
  **D** closes the audience window and opens it again. Closing the window ends the talk and
  closes the audience view. Switching to another project hides both windows
  and the talk keeps running; coming back shows them again. The finished deck
  exports to PDF. On macOS with **Displays have separate Spaces** turned off,
  the talk's windows use a fullscreen that leaves the other screens alone when
  the app or ⌃⌘F enters it; the green button's fullscreen blanks them.
- **Export PDF** writes `<deck>.export.pdf` beside the deck: every slide of
  the talk with your layers, plus a poster page for each GIF or video between
  slides (switch those off under **Export** in the Theme panel). **Export
  slides** writes `<deck>.slides.pdf`, one page per slide, the way PowerPoint
  exports a PDF. Each Beamer frame built up with `\pause` or `\only` appears
  once, as its last, complete page with that page's layers and the footer.
  GIFs and videos are left out, both between slides and on them; a PDF
  exported from PowerPoint already shows a GIF's first frame where it sat.
  Both exports leave skipped slides out.

### While presenting

- Press **?** (or the keyboard button in the bar) to see every shortcut. Esc
  or a click outside closes the list.
- To jump to a slide, click the slide counter in the bar, type the slide's
  number (as in the overview) and press Enter; Esc leaves it. Typing the
  number and Enter with the bar hidden does the same. The counter in the
  editor's toolbar takes a number the same way.
- **Esc** closes the topmost thing first: the laser or marker (then a Focus
  or Zoom box), the shortcut list, a slide number you were typing, the
  overview, a blank screen. It ends the talk only when nothing is open.
- On a video between slides, **M** turns its sound on or off for that stop
  only (the deck is not changed); it does nothing on other slides. The notes
  show the seconds left and whether sound is on.
- While a GIF or video between slides plays, the notes column shows its
  controls: a position bar (click it to jump, on a video), restart, 5 s back
  and forward (video), play/pause and slower/faster (¼× to 4×). The bar at the
  bottom has play/pause and restart too. Keys, from either window: **K**
  pause/play, **R** play again from the start, **J** / **L** 5 s back /
  forward, **[** / **]** (or **<** / **>**) slower / faster. The projector's copy follows. A
  paused clip that would move on by itself waits until you play it or step
  on; leaving the stop forgets the pause and speed (the deck is not changed).
- Slides came up on your screen and notes on the projector? Press **S** (or
  the two-screens button in the bar, shown while the audience window is open
  on a desk with two or more screens): the two views trade screens. The next
  talk opens the audience window on that screen again.
- After **B** or **W** blanks the screen, the next step (from either window or
  a clicker) only brings the slide back; it does not move on.
- The timer's target length and the notes text size are remembered for your
  next talk.
- With an audience window open, the **laser** and **marker** show on the
  projector too, on the same spot of the slide, even though the two screens
  are shaped differently. A window opened mid-talk shows what is already
  drawn.
- Hold the left button with the laser on to draw a laser line around
  something: it stays while you hold, then fades out slowly. It shows on the
  projector too and clears when you move to another slide.
- Marker strokes belong to the slide: they clear when you move to another
  slide (build steps keep them), and Undo and Clear act on both screens. Over
  an animation between slides the laser shows only on your screen and the
  marker does not draw.
- Two more tools sit beside the laser in the pen toolbar. **Focus**: drag a
  box on the slide and everything outside it blurs. **Zoom**: drag a box and
  it is magnified to fill the screen (up to 4×). Drag again to replace the
  box; a plain click with the tool removes it. Both show on the projector
  too, and go away on the next slide, with Clear, or with Esc once no tool
  is armed. Marker and laser keep working on a zoomed slide.
- In the audience window, Esc on a blanked screen brings the screen back
  first and a second Esc closes the window; Shift+Esc or Q ends the talk on
  both screens. F11 (macOS: ⌃⌘F) makes it fullscreen even with one monitor;
  if the projector is unplugged mid-talk it leaves fullscreen so you can move
  it.
- If an audience window or a fullscreen PDF stays on "Waiting…" (the talk or
  its tab closed while it came up), a second line says so after a few
  seconds. Press Esc to close it.

### The phone as a clicker

While a talk runs (in the deck's window or the speaker window), the project
screen on your phone shows a **Presenting <deck>** card. Open it for the
**Clicker**: **Previous** and **Next** as two big halves, the slide number and
build steps, the slide's speaker notes (**A−**/**A+** to resize), the talk
timer, **Black** and next/previous slide. A Bluetooth clicker's keys work too
(→ / Page Down / Space forward, ← / Page Up back, **B** black). Each press names
the stop the phone saw, so a double tap moves the talk one stop, not two; a
blanked screen is woken first, as with the keyboard. **Black** also clears a
white screen you blanked with **W**. Two decks with the same name show their
folder on the card, and a deck open on the phone offers only its own talk's
Clicker. The phone shows no slides,
needs the project's phone switches (project files) and the Deck presenter
experiment, and cannot end the talk.

## Writing speaker notes into the deck file

While **Deck presenter** is on, every agent tab gets the `tabtivity-deck`
skill (in Claude also the `/tabtivity-deck` command): it walks the agent
through this section and the next, so asking it to add notes, builds or an
arrow to a deck is enough. Switching the experiment off takes the skill away
again from the next agent tab you start.

An agent (or you, in a text tab) can write or change a deck's speaker notes
directly in `<name>.tabdeck.json`. The file is plain JSON, two-space indented:

```json
{
  "version": 1,
  "base": "talk.pdf",
  "slides": [
    { "id": "s1k3fq", "anchor": { "page": 1, "line": 12 }, "objects": [],
      "notes": "Greet the room.\nSay what the talk is about.", "transition": "none" },
    { "id": "s2w8zm", "anchor": { "page": 2 }, "objects": [], "notes": "",
      "transition": "none" }
  ]
}
```

- Each entry of `slides` is one slide; its `anchor.page` is the 1-based page
  of the base PDF it shows. `notes` is that slide's speaker notes: plain text,
  `\n` for a new line, no Markdown or LaTeX. An empty string means no notes.
- To change notes, edit only the `notes` strings. Keep every other field and
  key as it is (ids, `anchor`, `objects`, `transition`, `skip`, `theme`,
  `detached`, …) and keep the slides in their order.
- A Beamer frame with overlays makes several pages, so several slides: put
  each note on the page where it should show. The `\note{…}` import in
  **Notes** mode does this matching for you, if the notes are in the source.
- A deck that was never opened may have fewer slides than the PDF has pages;
  open it once in Tabtivity to fill in one slide per page before writing
  notes for the missing pages. A file that is not valid JSON does not open,
  so check it parses after editing.
- An open deck picks up the change within a few seconds and says it was
  reloaded. If you have unsaved edits in it at that moment, it keeps yours
  and asks whether to reload instead. A talk in its own window picks the
  change up too.

## Animations in the deck file

There are two ways to animate, and they combine. Pick by where the thing to
animate lives.

**A. Beamer overlays in the `.tex` (best for an algorithm, a proof, a figure
that grows).** Reveal the content step by step inside one frame with `\pause`,
`\only<2>{…}`, `\uncover<3->{…}`, `\visible<2->{…}`, `\alert<2>{…}` or, in
TikZ, `\onslide<2->{…}` and `visible on=<2->`. Each overlay makes one more PDF
page. Recompile, then:

- Tabtivity reads the `<name>.nav` file the build writes beside the PDF and
  treats the pages of one frame as the steps of one slide: the speaker view
  counts frames and shows "step k / n", the next-slide preview shows the next
  frame, and ↑/↓ jump a whole frame. Each page is still its own slide in the
  deck, with its own layers, notes and transition. If the page count of the
  `.nav` does not match the PDF (a stale build), every page counts as a slide
  of its own: recompile.
- For a smooth change between the pages of a frame instead of a cut, set
  `"transition": "fade"` on those slides. The old page stays up and the new
  one fades in over it, so what both pages share stays perfectly still and
  only the new part appears. A slide's `transition` is how the talk **leaves**
  that slide, so the last page of a frame may keep its own (or `"none"`).
  Set it in the deck's **Animate** mode (**Use for all steps of this frame**
  sets the whole frame at once), or in the file.
- `anchor.frame` in the file is written by Tabtivity on every load. Do not
  write or change it, like `anchor.line` and `anchor.print`.

**B. Objects with build steps in the deck file (extra labels, arrows, boxes
on top of the PDF).** Add objects to a slide's `objects` list. Each has a
`build` that says when it shows up. Example, a slide that fades a caption in
on the first press and draws an arrow on the second:

```json
{
  "id": "s1k3fq", "anchor": { "page": 3, "line": 40 }, "notes": "",
  "transition": "fade",
  "objects": [
    { "id": "o-caption", "kind": "text", "text": "Pop the smallest key",
      "x": 0.55, "y": 0.3, "w": 0.35, "h": 0.12, "rot": 0, "opacity": 1,
      "padding": 2, "fill": "#fff3b0",
      "style": { "family": "sans", "size": 14, "bold": false, "italic": false,
                 "color": "#111111", "align": "left", "lineHeight": 1.25 },
      "build": { "step": 1, "effect": "fade" } },
    { "id": "o-arrow", "kind": "shape", "shape": "arrow",
      "x": 0.3, "y": 0.36, "w": 0.24, "h": 0, "rot": 0, "opacity": 1,
      "stroke": "#cc0000", "strokeWidth": 2, "head": "arrow",
      "build": { "step": 2, "effect": "draw" } }
  ]
}
```

- **Builds.** `build.step` 0 (or no `build`) means visible from the moment the
  slide appears. Step 1 shows on the first advance, step 2 on the next, and so
  on; the highest step is the number of advances the slide takes before the
  next slide. Objects with the same step appear together; leave no gaps.
  `effect` is `none` (appears at once), `fade`, `rise`, `scale`, `wipe` or
  `draw` (for lines and arrows). A `build` without an `effect` fades.
- **Geometry.** `x`, `y`, `w`, `h` are fractions (0 to 1) of the page, with the
  origin at the **top-left** and `y` growing downward. `rot` is degrees
  clockwise about the box centre; `opacity` is 0 to 1. Later objects in the
  list are drawn on top of earlier ones. A missing `w`/`h` becomes 0.2/0.1,
  a missing `x`/`y` becomes 0.
- **Colours** are `#rrggbb` (also `#rgb` and `#rrggbbaa`); anything else falls
  back to the default. Font `size`, `padding` and `strokeWidth` are in PDF
  points, not fractions.
- **Text:** `text` (plain, `\n` for a new line; it wraps inside the box),
  `style` (as above; any part left out takes the default 14 pt black sans),
  `padding`, optional `fill`, `stroke` (draws a border; `strokeWidth` sets
  its width) and `list` (`{ "kind": "bullet" | "number" | "alpha" | "roman",
  "start": 1 }`, one item per line).
- **Shape:** `shape` is `rect`, `roundrect` (optional `radius`, 0 to 1),
  `ellipse`, `line`, `arrow` or `callout`, with `stroke`, `strokeWidth` and an
  optional `fill`. A `line` or `arrow` runs from the box's top-left corner to
  its bottom-right corner (`h: 0` makes it horizontal); `head` and `tail` put
  a marker (`arrow`, `dot` or `bar`) on the bottom-right and top-left end. An
  `arrow` shows no arrowhead unless `head` is `"arrow"`.
- **Image:** `src` (a path relative to the deck file's folder, no `..`),
  `fit` (`contain`, `cover` or `stretch`). An image whose `src` is a `.gif`
  plays as an animation on the slide, in the editor and in the talk, and the
  speaker view marks the slide; give it a `build` to start it on a press. **Icon:** `icon` (a key from the icon picker, such as `check`,
  `arrow`, `star`, `warning`), `color`, `strokeWidth`.
- **Ids** must be unique across all slides and objects of the file. A missing
  id is made up on load; a repeated one is replaced by a new one and the deck
  says it repaired something. Use readable ids such as `o-caption`.
- An object of an unknown `kind`, an image without `src` or an icon without
  `icon` is dropped on load, and a deck that dropped something is not saved
  over automatically: fix the object instead.
- **`after`** on a slide plays a GIF or a video between it and the next slide:
  `{ "id": "g1", "src": "figs/loop.gif", "fit": "contain",
  "background": "#000000", "advance": { "on": "manual" }, "poster": 0 }`.
  `advance.on` is `manual` (waits until you advance), `end` (plays once, then
  moves on) or `end-after` (with `"loops": 3`). A `manual` clip loops while it
  waits; `"loop": false` plays it once and holds its last frame instead (the
  **Loop** checkbox in Animate, on by default). The `src` extension decides:
  `.mp4`, `.m4v`, `.webm`, `.mov`, `.mkv` or `.ogv` is a video, anything else
  a GIF. For a GIF `poster` is a frame number; for a video it is **milliseconds**
  into the clip. A video also takes `"start"` and `"end"` (ms, play only that
  part; `end` must be after `start`) and `"sound": true` (default: silent).
  A build from before videos keeps `src`, `fit`, `background`, `advance` and
  `poster` of such an entry when it saves, but drops `start`, `end` and
  `sound`. **`skip`: true** keeps a slide in the deck but out of the talk.
- Keep the slides in order, leave `anchor` alone, and keep the file valid
  two-space JSON; an open deck reloads it within seconds, as described above.

**Adding GIFs (for an agent).** Put each GIF inside the project folder,
beside the deck or in a subfolder of it (for example `<deck name>.media/`),
then add an `image` object for a GIF that sits on a slide, or `after` for a
clip that plays full screen between two slides. Do it yourself; do not ask
the user to copy files you can reach. Only a GIF outside the project folder
(a download, another project) has to be copied in by the user first.

GIFs from a PowerPoint the deck's PDF was exported from: the `.pptx` is a ZIP
file. Read it with a script, never by hand:

- `ppt/presentation.xml` → `<p:sldSz cx cy>`, the slide size in EMU.
- `ppt/slides/slideN.xml` → each `<p:pic>` with `<a:blip r:embed="rIdK">`
  and its box `<a:off x y>` / `<a:ext cx cy>` (EMU; inside a `<p:grpSp>`
  apply the group's `<a:chOff>`/`<a:chExt>` mapping first).
- `ppt/slides/_rels/slideN.xml.rels` → `rIdK` → `../media/imageM.gif`.
- Slide N of the `.pptx` is page N of the exported PDF unless the
  presentation has hidden slides (`show="0"` on `<p:sld>`), which the export
  leaves out. Put the object on the deck slide whose `anchor.page` is that
  page, with `x = off.x / sldSz.cx`, `y = off.y / sldSz.cy`,
  `w = ext.cx / sldSz.cx`, `h = ext.cy / sldSz.cy`. The PDF already shows the
  GIF's first frame there, so the animation covers it exactly.

For a plain PDF without editing, **Fullscreen** in the PDF toolbar is enough
(see `pdf-and-markup`).

## Hiding the other windows while you present

While a PDF is shown fullscreen or a deck's audience window is open, every
other Tabtivity window is covered by a plain panel, "Hidden while
presenting". If you share the wrong window, or the wrong screen, in a video
call, the call shows that panel instead of your mail or terminals. During a
deck talk your speaker window (notes, timer, next slide) stays uncovered;
click **Show** in the main window to keep editing beside it.

- Click **Show** in a covered window to see it again. Each window comes back
  on its own click. The panel stays when the presentation ends, because you
  may still be sharing.
- On Windows the covered windows, and any open browser windows, are also
  hidden from screen capture, so a share shows them black. macOS is asked for
  the same, but macOS 15 and later ignore it for most screen sharing, and
  Linux has no way to do it: there count on the panel alone, which does not
  cover a browser window.
- After you close a fullscreen PDF, the panel also offers **Back to
  fullscreen**, which reopens it on the sheet you left. Your other windows
  stay covered.
- Desktop calendar reminders wait until the presentation ends. Reminders on
  your phone still arrive at once.
- **Ctrl+Shift+Alt+H** covers every window without presenting, for calls
  where you share something else. Pressed in a covered window, it shows that
  window again. You can rebind it under **Settings → Keyboard**.
- Turn the automatic panel off with **Hide other windows while presenting**
  in **Settings → Appearance & layout**. The shortcut still works.
