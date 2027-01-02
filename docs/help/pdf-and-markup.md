---
id: pdf-and-markup
title: PDF viewer, redaction and marking up PDFs for an agent
keywords: [pdf, viewer, zoom, find, contents, chapters, arrange pages, rotate, turn page, insert pdf, merge, reorder, redact, black out, print, fullscreen, present, mark up, markup, pen, highlighter, round, apply marks directly, undo, subagent, markup_ask, markup_done, tick, approve, markdown, html, web page]
related: [files-and-viewers, latex-and-presenter, mobile, workspace-apps]
---

PDFs open in Tabtivity's own viewer. Besides reading, you can rearrange
pages, black out text for real, print, and mark the PDF up with a pen so an
agent makes the changes for you.

## Reading

The toolbar has zoom and **Fit page width**, **Go to page**, **Find** (Enter
and Shift+Enter step through matches, with **Match case**) and **Contents**
(the PDF's chapters, when it has them). **Fullscreen** shows the PDF in a
window of its own: ← and → turn the page, Esc closes it. With two or more
screens, **S** (or the bar's screen button) moves it to the next screen; the
screen it ends on is remembered for the next time. Switching to another
project closes it; coming back opens it again on the page you left.
**L** (or the bar's laser button) turns on a laser pointer; hold the left
button and move to draw a laser line, which fades out slowly once you let go.
A plain click still turns the page. The laser in the pen button's tools over
any viewer, and in the deck presenter, draws the same lines.
**Open in external app**
hands the file to your system's PDF reader.

Drag over the page's text to select it, across lines, columns and the gaps
between them. A small bar offers highlight colours, **Highlight and write a
remark**, and a switch for copying the selection to the clipboard by itself.

## Filling in a form

A PDF with form fields shows a **Fields** switch in the toolbar that tints
them. Click a text field to type (Enter, Tab or clicking away keeps it, Esc
cancels), tick check boxes and radio buttons, and pick from drop-downs and
lists; Tab and Shift+Tab walk every field across pages, and a field shown on
two pages takes the value on both. Filled-in values are saved with the
remarks switch on, or with **Save**; the saved file keeps its form, bookmarks
and links and opens filled in in other readers. A save that rebuilds the PDF
(pages moved, merged or blacked out) cannot keep the form: it asks first and
keeps every value as part of the page.

## Arranging pages

**Arrange pages** lets you reorder and delete pages, and **Insert PDF** adds
the pages of another PDF from the same project (in a box, from any member —
see `containers-boxes`). **Rotate pages** turns the page in view, or all pages,
a quarter turn right or left; to turn several chosen pages, select them in the
Arrange pages strip and right-click. Undo and Redo work on these changes. Nothing is
written until you press **Save**.

## Blacking out text (redaction)

**Black out text** is a real redaction, not a black rectangle on top. Drag
over what must go, or search and use **Black out all N matches**. When you
save, the pages you marked are rewritten as images, so the covered text — and
all other text on those pages — is gone from the file. Pages you did not
mark keep their text. Marks follow their page if you reorder it and can be
undone until you confirm **Black out and save**.

On the phone, **Black out** in a PDF's reader works the same way, but never
changes the PDF: drag across words or draw boxes, then **Make copy** gives
`<name>-redacted.pdf`, with the marked pages as images and no metadata. Share
or save it, or use **Add to folder** where the desktop lets the phone add files
to the project. An encrypted PDF cannot be blacked out on the phone.

## Printing

**Print** (or Ctrl+P) opens a preview with the copy count and the document's
own settings, then follows the job through the printer queue. The printers and
their queues are in the print manager (`workspace-apps`).

In the preview, **Pages** picks all, odd, even or a custom range ("1-3, 5"),
and a strip of page thumbnails lets you reorder, turn or delete pages for this
job only. With a custom range the strip shows just the pages that print, and
editing it rewrites the range. Right-click a page in the viewer and choose
**Print from here** to open the preview on that page to the end. When several
pages go on one sheet, or the printer prints both sides, the Print button
counts sheets as well as pages ("Print (12 pages on 3 sheets)").

## Marking up a PDF for an agent

**✎ Mark up** in the PDF toolbar (also on the PDF of a TeX workspace) opens
markup mode: a small tool dock floats over the pages (drag its grip to any
edge, click it to fold the dock away) with a pen, highlighter, eraser, lasso,
text note and proofreading marks, plus Undo and Redo. Click the active tool
again for its options (size, colour, favourites); hold **E** to erase while
held. Write what should change, as you would on paper, then **Submit** in the
bar at the top (the steps below).

Drawing works like a handwriting app, with a mouse, a pen tablet or a touch
screen: the pen and the highlighter smooth what you draw (a mouse's jagged
steps come out as a clean line, a pen keeps its pressure), and the line
follows the pointer right up to its tip. The pen's options offer five kinds:

- **Ballpoint** — one even width.
- **Fountain pen** (the default) — follows a pen's pressure; with a mouse or
  a finger a little wider when slow, with soft ends.
- **Brush pen** — from a hairline to a wide stroke.
- **Dashed** and **Arrow**.

With the pen's options open, **P** steps through the kinds; a favourite keeps
its kind. Hold a stroke still at its end and it becomes a straight line, an
ellipse, a rectangle or a triangle (**⋯ → Straighten a held stroke** turns this
off). In the eraser's options, **Return to the pen after erasing** gives back
the tool you had once one erasing stroke ends (a held **E** always gives it
back when you let go, and a pen's eraser end never takes it).

What Submit does:

1. Tabtivity saves a marked copy, `<name>-marked.pdf`, into the project's
   `.tabtivity/inbox/` folder.
2. It sends a prompt with the file, the marked copy and your notes to an agent
   tab of the same project — the bar shows which (**Send to**); click it to
   pick another. If the agent is busy, the prompt waits in its queue.
3. Markup mode stays open. Each Submit is a **round**; you can keep marking
   while the agent works.

When the agent rebuilds the PDF, Tabtivity loads the new pages under your
marks (or offers **Reload PDF**, if you turned that off). Marking works on
local projects in the main window, on the PDF as saved (save page changes
first). Leaving the mode (**Done**, the **Mark up** button or Escape) keeps
your marks, the message and the rounds; the agent panel, the marks list and a
selection are put away, so coming back starts with the pages and the tools
only.

### One markup per file, for the whole project

The first mark on a file starts its **markup**: the marks, the message, the
rounds and the agent's ticks, kept by Tabtivity for the project (never in the
project folder) and saved as you draw. It stays until you finish it, whichever
pane, window or phone shows the file: open the file in a second pane or on the
phone and the same marks are there, and a change made in one shows up in the
other (the bar says so; Undo then starts over from there). Every agent tab of
the project can ask about it, and the question card names the tab that asked —
the answer goes to that tab.

- **Finish** (beside **Done**) ends the markup: every mark on the file goes,
  sent or not, for every pane and agent tab. It asks first while marks are
  left.
- A markup also ends by itself once nothing is left in it — for example when
  you approve the last ticked marks. Markup mode then closes with a short note
  beside the **Mark up** button.
- A file with an open markup has a pen beside its name in the **Files** tree
  (in the accent colour while it waits on you), and the **Mark up** button
  shows a dot while a question or ticked marks wait.
- The **Markups** group in the root console's Needs-you rail lists every open
  markup: the ones waiting on you first, the others folded below. Click a row to
  open the file in markup mode; **Go to tab** brings up the agent tab of its
  last round, **Finish** ends it there.
- While an agent tab works on a markup, **↩ <file>** above its prompt opens the
  file in markup mode.

**Marks** in the bar lists every mark of the file: the ones not sent yet by
page, then the sent ones by round. Click a row to jump to its page; the mark
is outlined there in the accent colour (a mark not sent yet is selected, too),
so you can see which one the row means. **×** on a row removes that mark.

Marks that belong together form one **remark**; the agent ticks them off as a
group (see below). The model chip beside the agent opens that tab's own model
list, to run the next round on another model.

### Markdown and HTML files

**✎ Mark up** is also in the toolbar of a Markdown or HTML file of the
project. It works on the rendered page: from **Edit** or **Source** it switches
to the preview, and unsaved edits have to be saved first. The page is shown
white and at a fixed width while you mark, so your marks stay on their words
at any zoom; an edit of the text can still move the words from under them. A
thin line across the page shows where one sheet ends and the next begins: a
stroke stops there, so mark each side on its own. Zoom with the **−**, **+** and **Fit** buttons, Ctrl and the
mouse wheel, or a pinch. Scripts of an HTML file do not run, and links are not
followed while marking.

The tools, rounds, questions and ticks are the ones of a PDF. The agent gets
the exact words under each mark and a simple drawing of every marked part of
the page (its text and your marks, without pictures), and it edits the file
itself: there is nothing to rebuild and no marked copy. Its edit appears under
your marks, and in a git project **Undo** puts the file back as it was when you
sent the round. That includes what you changed in it yourself before the agent
finished, so leave the file alone until then. Files up to 4 MB can be marked.
The phone lists these markups and opens the file, but marks are drawn on
the desktop only.

## Apply directly, or list first

Settings → Agents → **PDF markup**:

- **Apply marks directly** (on by default): the agent makes the changes right
  away and **Undo** in the Agent panel restores every file the round changed (a
  dialog lists them first). Where no undo is possible — for example the
  project is not a git repository — the agent lists the changes first.
- With it off, the agent first lists what your marks ask for; **Make these
  changes** tells it to go ahead.
- **Questions about your marks**: how often the agent stops to ask — from
  **Ask always** to **Never ask** (default: **Ask often**, whenever a mark leaves
  a choice).
- **Hand each Submit to a new subagent**: each round goes to a new background
  subagent, so rounds run side by side (for CLIs that have subagents, such as
  Claude Code).
- **Mark up prompt** and **"Make these changes" prompt** are the texts sent to
  the agent; **Use the default** restores them. The phone keeps its own.

## The agent's questions and ticks

Agent tabs that run on this computer can ask you about an unclear mark and tick
marks off: Claude, Codex, OpenCode and Copilot, and a tool-capable Local Model
tab with its **MCP** chip on. Other agent CLIs can reach the same tools through
the `tabtivity-mcp` command. Remote, VM and container tabs don't have them.

When an agent asks while you mark, the question comes up by itself as a card
over the page, picture or model, in a PDF or document with a numbered pin on the
page; pick an answer and **Send answers** (it becomes the agent's next prompt).
**×** or Escape puts the card away: the question stays in the **Agent** panel of
the bar. **How often to ask…** under the questions opens the setting for it. After making a change it can tick the mark off: a green
**✓** appears on the remark — click it to approve and remove those marks, or
**Approve all**. Nothing is removed without your click, and **Undo** brings
approved marks back. Details, and how to switch this off, are in `mobile`
(sections "The agent's questions about your marks" and "Marks the agent has
done").

## On the phone

The same markup — finger or Apple Pencil — is in Tabtivity Mobile, with the
same rounds, questions and ticks. See `mobile`.

Drawing on the phone:

- **Pen kinds**: tap the armed Pen again for its options. One row picks the
  pen: **Ballpoint** (one even width), **Fountain pen** (the default: follows
  the Pencil's pressure, or a finger's speed a little, with short tapered
  ends), **Brush pen** (the same over a wider range, with longer tapers),
  **Dashed** or **Arrow**. A saved favourite keeps the pen kind and shows its
  icon.
- **Shapes on hold**: draw a line, rectangle, triangle or circle and hold the
  pen still at the end; the stroke snaps to the clean shape. Lift there to
  keep it, or move on to keep the stroke as drawn.
- **Eraser returns**: in the Eraser's options. When it is on, the tool you
  had before comes back as soon as you lift the eraser. While you rub, a ring
  shows how far the eraser reaches.
- **Gestures**: pinch with two fingers to zoom. Tap twice with two fingers to
  undo, and twice with three fingers to redo; a short note says what
  happened. The ⋯ menu lists these gestures.
