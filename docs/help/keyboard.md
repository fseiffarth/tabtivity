---
id: keyboard
title: Keyboard shortcuts and Tabtivity navigation
keywords: [keyboard, shortcut, hotkey, keys, tabtivity navigation, steering, chord, rebind, f1, cheat sheet, navigation]
related: [tabs-and-panels, settings-and-appearance]
---

Every key below is a default — the Tabtivity navigation keys included. Rebind any
of them in Settings → General → Keyboard Shortcuts: click a key and press the
new one, **×** turns a chord off (or drops one Tabtivity navigation key), Reset brings the
default back, and the panel warns about collisions. On macOS, ⌘ takes the
place of Ctrl. **F1** opens the cheat sheet with every effective binding.

## Window and view

| Default | Action |
|---|---|
| F11 | Toggle fullscreen for the window you're in — the main window, a popout or a presenter window (same as the fullscreen button beside minimize) |
| Ctrl+B (⌘B on macOS), or Alt+1 from a terminal | Show/hide the side panel. Ctrl+B is left to terminals and text fields |
| Super (Linux, when the desktop leaves it to the window) or F9 | Show/hide the side panels. To bind a lone Super tap yourself (Linux only), press and release Super while capturing |
| Esc | Leave a pane's in-app fullscreen (dialogs always close on Esc) |
| Ctrl + / − / 0 | Zoom the interface in / out / reset — in an agent tab its font, in an editor its text |
| Ctrl+Shift+Alt+H | Cover every window (the privacy curtain); again, in a covered window, shows that one |

## Navigation

| Default | Action |
|---|---|
| AltGr+Tab / AltGr+Shift+Tab | Next / previous project (AltGr = the right Alt key) — from a focused terminal too; Alt+Shift+→ / ← work as well, and are the default on macOS |
| Ctrl+Shift+PageDown / PageUp | Next / previous box |
| Ctrl+K | The command palette (left to a focused terminal or text field, where Ctrl+K is the shell's or the prompt's own) |
| Ctrl+Shift+R | Open / close the root console |
| Ctrl+Shift+S | The root console with a shell at the project's root — from a focused terminal too |
| Ctrl+Shift+Y | Open / close Tabby in the Cockpit window — from a focused terminal too; on another view of that window it switches to Tabby |
| Ctrl+Shift+A | Search tabs: every project's tabs in one list (the command palette on `@`) — from a focused terminal too |
| Ctrl+Shift+P | Quick open: the project's files by name (the command palette on `#`) — from a focused terminal too |
| Ctrl+P | Print the viewer you are in (Markdown, text, TeX source, image, PDF); a terminal keeps the key |
| Shift+Space | Enter Tabtivity navigation |
| F1 | Shortcut help |

## Tabs and panes

| Default | Action |
|---|---|
| Ctrl+Shift+← / Ctrl+Shift+→ | Previous / next tab in the pane — from a focused terminal too (a program in it then never gets these keys; plain Shift+←/→ is left to it, e.g. an agent CLI's own use of it) |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab of the project, through all its panes in order (focus moves to the pane that holds it, wrapping) — from a focused terminal too |
| Shift+Tab | Cycle tabs in the pane |
| Ctrl+Shift+↑ / Ctrl+Shift+↓ | Cycle pane focus up / down |
| Ctrl+Enter | Toggle the focused pane's fullscreen |
| Shift+F | Toggle the pane's docked file viewer |
| Ctrl+Shift+H | Hide the focused pane |
| Ctrl+W | Close the active tab |
| Ctrl+Shift+W | Close the focused pane |
| Ctrl+Shift+Alt+W | Close all tabs in the project |
| Ctrl+Shift+T | Reopen the last closed agent tab, resuming its conversation (works from a focused terminal; in a popout window it reopens into that window) |

## New tabs

Each opens a tab in the focused pane of the window you're in — the main window
or a popped-out one — and puts the cursor in it, from a focused terminal too. The + menu shows each chord beside its
entry.

| Default | Action |
|---|---|
| Ctrl+Shift+N | New shell |
| Ctrl+Shift+M | System Monitor (focuses it if the pane's scope already has one) |
| Ctrl+1 | New tab with your default agent (set in the 🧠 menu) |
| Ctrl+2 … Ctrl+9 | The + menu's other agents, in the order it lists them |

To choose which agent each number opens, reorder them with ↑/↓ in
**Settings → Agents → Manage CLIs** (also the 🧠 menu's Manage CLIs…); each installed agent shows
its chord there. Once you have moved one, the list order is the numbering —
Ctrl+1 is the top agent rather than the default one.

Inside the mail, calendar or to-do window, Ctrl+1 … Ctrl+9 open no tab in the
pane underneath: they dock that number's root-console agent in a column beside
the app, numbered as the root console's `+` menu numbers them (only agents with
the **Root** chip). See `mail-calendar`.

## Tabtivity navigation

Press **Shift+Space**. A bar docks under the panes (the level ladder
Projects › Subwindows › Tabs › Inside — Bars leads it on the project level,
Subwindows is left out with one subwindow — the move keys, the jumps, and the keys
that leave) and every other key shows as a small coloured cap on the control it
fires: W on the tab, N O 1–9 + above the + button, Space L G K on the prompt line,
M C T , on the status bar, B P on the side rail. **H** folds the bar down to its
ladder. The app answers single keys, even while a terminal has focus. Shortcuts
with Ctrl, Alt or ⌘ keep their usual meaning and never reach the terminal:
**Ctrl+P** prints the tab you are steering, Ctrl+K opens the command palette,
Ctrl+B shows the side panel. (Mid-word, with Shift still held
from a capital, Shift+Space stays a plain space.) The mode opens on the
current project's tabs; **E S D F** work like **↑ ← ↓ →** throughout.

| Key | Action |
|---|---|
| (unbound) | Next / previous tab (Shift: back), running on into the next subwindow past the last one, on the subwindow level too. No default key — Tab cycles the Reader views; bind one in Settings → Keyboard |
| S F / ← → | Previous / next tab within the subwindow, wrapping — never into another one; Shift+←/→ switches the subwindow (on the subwindow level: subwindow; on the project level: project) |
| E / ↑ | Up a level: tabs → subwindows → projects → the bars (the top bar and the status bar, walked as one row; the subwindow level only exists with two or more subwindows; with one, ↑/↓ skip it) |
| D / ↓ | Back down a level |
| 1–9 | Tabs: new agent tab — or, on a tab that is asking, pick that option of its question at once (the free-text option opens the Chat view's field, or on the Terminal view moves the highlight there and hands you the terminal). Projects: jump to a station (1 = root, 2 = first pill) |
| K / L | On an agent tab whose Chat shows prompts still queued behind a busy turn: **K** Send now (a Claude tab sends the queue into the turn with Claude's own Ctrl+X Ctrl+S, so a running command moves to the background; a Codex tab takes the queue in at its next step, nothing stopped; OpenCode stops the turn so the queue goes at once; steering stays on), **L** Cancel and edit (takes the queued prompts back into the text box and hands you the keyboard). Shown only while the bubbles' buttons are |
| N / O | New shell / System Monitor tab (on the projects level N is a new project) |
| M / C / T / U | Mail / calendar / to-do board / the cockpit's Now view, from the projects or any tab bar |
| + | The new-tab menu, walked with E/D; **/** types into its search |
| , | Jump to a project: before you type, your other open and recently used projects sit round the field (1 = the one you came from); type a name to narrow them. With ten or fewer on the wheel, their digit (1–9, 0) opens one at once |
| V | Toggle the pane's file viewer |
| Tab / Shift+Tab | On an agent tab with a view strip: the next / previous view, Chat → Data → Diffs → Terminal (wraps; views with nothing to show are skipped). Works on the subwindow, tab and Inside levels and keeps the level |
| W | Close the active tab: it asks first; W again (or Y, Enter) closes, Esc keeps it |
| A | Walk the card over the active tab (Undo clear, a sign-in link) |
| G | On an agent tab whose Chat lists subagents: open its Subagents list and walk it — E D move, Enter opens a subagent's conversation and the highlight moves to its bar (‹ back, ‹ › previous / next); with one already open, G lands on its bar. Esc closes the list |
| . | The right-click menu of the active tab (projects: of the project; in a panel: of the highlighted row) |
| B | Open the side panel |
| P | Toggle the side panels |
| Q / R / X | Next tab waiting for an answer / working / done (Shift: previous) |
| Backspace | Back to the tab you were on before Q / R / X (again: return). Answering a question you jumped to with Q brings you back by itself |
| / | Open Settings and walk it: ← → pages, E D controls |
| ? | Open the cheat sheet: E D scroll it |
| Space | On an agent tab: with its Chat, Diffs or Data view shown, the Chat's own input field appears (hidden while steering) and takes the keys; Enter sends and hides it, Esc hides it without sending. While a new chat is still starting or the agent asks a question, the field still takes your text; Enter keeps it and says why, so send it once the agent is ready. In the Terminal view: a prompt box in the window's middle; Enter sends, Esc returns. Its chips (Alt+M model, Alt+E effort, Alt+C clear, Alt+P / Alt+G plan / goal) include Alt+T Commit: a list of the three commit prompts (↑/↓, Enter or a digit sends one), as the Chat box's Commit chip |
| Esc / Enter / Shift+Space | Leave Tabtivity navigation and focus the selected file editor or terminal (Esc inside a panel or menu backs out of it first). After editing, pause briefly and press Shift+Space to navigate again |

**PgUp / PgDn** scroll the active tab a screen, straight from the tab level.
**D** from the tab level steps *Inside* the active tab: the arrows stop
switching tabs and move through what the tab shows (PgUp / PgDn step in too). The ladder names what you
are in (the terminal, the document, the chat). Space, K / L, the answer digits,
Tab and Enter keep working there as on the tab level; a tab that starts
asking puts you back on the tab level.

| Key | Terminal or the Chat view | Document |
|---|---|---|
| E D / ↑ ↓ | Scroll a few lines, as the mouse wheel does; hold to keep going (Shift: a whole screen) | The same |
| PgUp / PgDn | Scroll a whole screen | The same |
| F / → | Back to the live end (the newest message) | Jump to the end |
| S / ← | Back to the tabs; the terminal returns to its live end | Back to the tabs; the document keeps its place |

The Diffs and Data views have their own keys Inside (PgUp / PgDn scroll a screen there too):

Inside an agent tab's **Diffs** view (D from the tab level while it shows), a
highlighted card is the cursor:

| Key | What it does |
| --- | --- |
| E / D (↑ / ↓) | Previous / next change card; E on the first card steps back to the tabs (holding E does not) |
| Shift+E / Shift+D | Previous / next changed file (All files first; after the last, back to All) |
| S / F (← / →) | Scroll the diff (Shift: a whole screen) |
| Z | Fold / unfold the card |
| N | Jump to the next New card |
| U | Switch between split and unified |
| O | Open the file in a tab (Shift+O: in a new subwindow) |
| V | Open the card's whole file in the diff viewer |
| C | Start a note to the agent on the card's first changed line (the box takes the keyboard; Ctrl+Enter saves, Esc cancels) |
| Enter / Space | Work here (leave navigation, the keys stay in the view) / the Chat's input field (else the prompt box) |

Dialogs and menus don't end the mode. Whatever comes up on top — a confirm, the
New project dialog, a right-click menu, a top-bar menu, the root console — gets
the highlight: E D go row to row, S F along a row, Enter presses, and Esc closes
it the way its own Escape would. The mode then returns to where the dialog was
opened. On the bars, S F walk the top bar's buttons and then the status bar's, and D drops a button's menu.
A text field takes your typing whenever the caret is in it: a dialog that
opens with one focused (New Folder, Rename project), an inline field a menu
pick opened (a tab's or box's rename), or Enter on any text field. Esc in a
dialog's field brings the highlight back to the dialog; an inline field's Esc
is its own (a rename cancels) and the mode comes back after it. The mode also
resumes by itself once the field or its dialog goes away (Enter submitted it);
a click elsewhere leaves it off.

In the new-tab menu (+), highlight **More agents**, **Cloud session**, or a row's
**▾** button and press Enter. E/D or ↑/↓ move through the submenu. Esc closes
one submenu at a time and returns the highlight to the button that opened it.

In the side panel (B) the highlight starts in the list, on the row you were last
on in that view. E D move one line (Shift: a screenful) and stop at the first and
last line; S F move along a row's own buttons, and on a folder F opens it and S
goes back up to its parent. On the view tabs S F switch the view; 1–9 switch to
that view from anywhere in the panel (the tabs show their number; the order is the
rail's: project views, then running ones, then CLIs and Archive) and land in
its list. Enter on a file opens it and takes you to its tab — a panel that B
opened closes; Shift+Enter opens it and stays in the panel.

Inside an agent's Reader **Data** view (Tab to it, then D) the files and then
the links are one list: E D move the highlight (E on the first row goes back to
the tabs), Shift+E / Shift+D jump to the other section, S F scroll the shown
file half a screen (Shift: a whole one), **O** opens the highlighted file as a
tab (Shift+O: in a new subwindow) or the link after the usual "Open link?" ask,
and **V** shows the file in the viewer beside the list. Moving the highlight
opens nothing; Enter stays Work here and Space the prompt box.

**In a popped-out window** the mode works the same on that window's own
subwindows and tabs: Shift+Space there docks the bar at its bottom, and the
tab, prompt, close and new-tab keys act in it. There are no projects in a
popout: **E / ↑** from its tabs (or its subwindows) walks its title bar — dock
back, hide and the window buttons, **Enter** presses one; **↑** stops there. The
ladder reads Title bar › Subwindows › Tabs › Inside (without Subwindows when the
window has one). One key always goes back to the main window: **Home** (or
**0**), the first key in the popout's bar, from any level, the title bar
included. It hands the keyboard over with steering on the main window's tabs
(the main window has no such key and ignores it); both keys are rebindable.
Only one window steers at a time, and steering follows the keyboard:

- **J** in the main window raises the next popout with steering on in it; J in
  a popout goes to the next popout, after the last one back to the first, and
  never to the main window (with a single popout it does nothing).
- Keys whose target is only in the main window — the project jump, mail,
  calendar, to-do, the cockpit, settings, the side panel and the panels — are
  listed in the popout's bar under *Main window*: pressing one brings the main
  window forward and runs it there.
- **Q R X** and Back walk the same tabs from either window and land on the tab
  wherever it lives, bringing its window forward.

If the desktop does not let a window take the keyboard (some Wayland
compositors refuse it), steering stays in the window you were in.

The phone has the same mode for a Bluetooth keyboard (Shift+Space, E S D F, Q R X, M C T,
digits to answer an agent): see "Steering with a keyboard" in the Mobile topic.

Each Tabtivity navigation action takes up to two keys (a letter and its arrow, say),
rebound in the same settings page under *Inside Tabtivity navigation*, one list per
level (*Inside a view* holds the letters that act once you are inside a Diffs or Data
view: fold, layout, open, other view, next new, add a note). A letter can mean one thing on the
projects level and another inside a pane; the bar, the caps and the cheat sheet always show the keys you have.

## In editors and viewers

The editor's own keys — Ctrl+F find, Ctrl+R replace, F3 / Shift+F3 next
and previous match of the last search, Ctrl+Space
autocomplete, Ctrl+Z / Ctrl+Y undo and redo, Ctrl+S save, Ctrl+Shift+C
comment the lines — are defaults too, in the settings page's *Editor* list.
Keys inside a suggestion, the find bar or a dialog stay as they are. In the
find bar, Tab / Shift+Tab step through the matches and Enter closes it with the
cursor at the current one.

- **Ctrl+Space** asks the local model for an autocomplete suggestion (when
  autocomplete is on for that file type). Tab accepts it, Alt+→ takes one
  word, Shift+Tab cycles the length (sentence → block → scope), Esc dismisses.
- TeX workspace: Ctrl+Shift+B saves and compiles; Alt+Shift+↑ goes up to the
  parent document; Alt+Shift+↓ goes back to the previous file.
- **Mark up** (a PDF or a picture, while marking; never while you type in a
  note, a comment or the message field): P H E L T K pick the pen, highlighter,
  eraser, lasso, text and proofreading tools (a held E erases until you let go
  of it), 1–6 pick a colour, **[** and **]** change the size, Ctrl+Z / Ctrl+Y
  undo and redo (the dock says what: *Undo draw · 2 marks · page 3*). With
  marks selected: the arrow keys nudge them (Shift: ten times as far, a run of
  nudges is one undo step), **Delete** removes them, Ctrl+D duplicates, Ctrl+C
  and Ctrl+V copy and paste onto the page on screen, Enter edits a selected
  note, **,** and **.** select the previous and the next mark. Ctrl+A selects
  the page's marks, Ctrl+Enter in the message field sends, Esc closes the
  panel, then lets go of the selection, then leaves the mode.

## In terminals

Copy, paste and keyboard select (Ctrl+Shift+C / V / X below) are rebindable
in the settings page's *Terminal* list.

- Click a link to open it in your browser; **double-click** it to copy it to
  the clipboard instead.
- **Select to copy**: drag over text and it is on the clipboard when you let
  go (a toast confirms, or says the clipboard refused it). This works in agent
  tabs too, even while the agent has the mouse. Alt+drag selects a rectangle.
- **Right-click** on selected text copies it and clears the highlight; with
  nothing selected, right-click goes to the program (Claude Code pastes).
- **Ctrl+Shift+C** copies the selection, **Ctrl+Shift+V** pastes (in agent
  tabs plain Ctrl+V and a double-click off a link paste too). Plain Ctrl+C
  still interrupts the program.
- **Pasting an image** (a screenshot on the clipboard, no text): an agent tab
  gets it as a PNG in the project's `.tabtivity/inbox/` folder and the prompt
  gets `@<file>`, just like a file dragged onto the tab; in the Chat view
  Ctrl+V in the text box does the same. A shell tab gets the path of a copy
  kept outside the project. Remote tabs can't take a pasted image.
- **Ctrl+Shift+X — keyboard select.** A cursor appears on the terminal cursor
  (or on an existing mouse selection) with a legend at the bottom of the pane:
  arrows or h/j/k/l move, Ctrl+←/→ jump by word, Home/End go to the line's
  ends, PageUp/PageDown by a screen, g/G to the top/bottom of the scrollback.
  Hold **Shift** while moving (or press **v**) to select, **V** for whole lines.
  **Enter**, **y** or Ctrl+C copies (with nothing selected: the cursor's line),
  **Esc** or **q** leaves. While it is on, no key reaches the program.


Cockpit steering: open Now with U while steering, or enter steering in an open
cockpit. Tab / Shift+Tab moves between its visible areas. In the roster, E/D or
up/down (also J/K) moves the selection; Enter jumps to its tab; Space/right
shows its detail; C continues; / opens its filter. Escape from the filter
resumes steering. In detail, steer to a question or composer and press Enter.
Escape returns a narrow detail to the roster before closing the cockpit.
Sliders take native keyboard control on Enter; the steering chord returns.
