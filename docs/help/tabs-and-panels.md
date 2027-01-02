---
id: tabs-and-panels
title: Tabs, panes and panels
keywords: [tab, tab search, find tab, pane, split, subwindow, detach, popout, file panel, file tree, viewer, root console, header, menu, restore]
related: [files-and-viewers, root-console, keyboard, scheduled-prompts, project-desktop]
---

## Add a tab

1. Click the `+` at the right end of any tab bar (every pane has its own).
2. Pick from the menu. The search box at the top filters the whole list;
   ↑/↓ and Enter pick without the mouse.
   - **Agents & CLIs** — installed agent CLIs. A short list shows first
     (Claude, Codex and Gemini by default; the "+ tab" chip in the Models &
     agents menu decides who is on it); **More agents & CLIs…** holds the rest.
   - **Local Model** — agents that drive your on-device Ollama model (see
     `local-models`).
   - **Shell** — a plain terminal in the project folder.
   - **Files** — an in-app file browser.
   - **Monitoring** — System Monitor, Disk Usage, Network Traffic.
   - **Workspace** — Calendar, Printing, the Skills library, and a Browser tab
     when that experimental feature is on.
3. The new tab opens focused in that pane.

Only agents whose CLI is installed are listed. Install missing ones from
Settings → Agents → Manage CLIs (see `agent-clis`).

## Arrange tabs

In Classic and Lantern alike, the **Focus pane** button (four corners pointing
out) beside the file viewer button on a main window tab bar lets that pane take
the whole workspace: its tabs and the project header stay visible while the
other panes and the side panel hide; in Lantern the top bar and its
"need you" button stay. While a pane is focused its frame turns
the accent colour and its tab bar shows how many panes are hidden and a
**Restore · Esc** chip. Click the chip or press **Escape** outside an editor or
dialog to get the same layout back. Switching projects or moving to a different
pane also ends Focus. (To work in a shell beside a pane, open a shell tab and
drag it onto the pane's edge.)

- What a tab shows: a working agent, or a shell running a command, says so
  only in its mark (the lamp in Lantern, ••• or ▶ in Classic). A tab that wants
  you is outlined: amber while its agent asks, green when it finished and you
  have not looked, red when its turn was interrupted. The tab you are on takes
  the pane's own colour and opens into it, with a line across its top (amber
  while its agent asks there). Long names fade out at a steady width; the hover
  card shows the whole name.
- When a bar holds more tabs than fit, it scrolls: the edges fade, and each
  arrow shows how many tabs are hidden on its side. An arrow turns amber while
  one of those hidden tabs is waiting for you.
- Drag a tab left/right in its bar to reorder it. Hold it over an arrow to
  scroll the bar that way.
- Drag a tab onto a pane's top/bottom/left/right edge to split; drop it in the
  middle to move it into that pane.
- Drag a file from the file tree onto a tab bar or pane edge to open it there.
- Drag a tab (or a whole tab bar) out of the window to pop it into its own
  window; drag it back to dock it.
- Name a subwindow: right-click the empty part of its tab bar → **Name this
  subwindow…**. The name shows beside the grip and is saved with the layout;
  save an empty name to remove it. A popped-out window is named the same way
  from its title bar, and the name also becomes the window's title in the
  taskbar and Alt+Tab. A named subwindow keeps its name when you pop it out or
  dock it back. A window split into several panes has its own name, and each
  pane can have one too; docking keeps the panes' names, not the window's.
- Right-click a tab for Rename, Duplicate, Close, Close others, and its task.
  Shift+right-click renames inline; double-click also renames.
- **Duplicate** on a Claude or Codex tab opens a copy that carries on from a
  fork of the original's conversation: both tabs keep its history and
  then go separate ways. A Codex tab running on a remote host, and every
  other agent, starts its copy in a new conversation.
- A new agent tab (Claude, Codex, a local-model tab, …) opens under its CLI's
  name. Once you send its first prompt, the tab bar shows that prompt's task
  name instead — shortened to about 40 characters — while the tab's hover card
  still names the CLI and lists the task under **task**; the phone names the
  tab the same way. After `/clear` the next prompt names it again, and an agent
  may shorten the name once itself (see `agent-clis`, "Rename your agent tab").
  A tab you renamed yourself keeps your name. Turn it off with **Name agent
  tabs after their first prompt** in Settings → Agents → Manage CLIs. An
  Antigravity tab (1.5.29 or newer) takes the title Antigravity generates for
  its conversation as soon as it has one, instead of the prompt's name.
- A thin bar along the lower edge of an agent tab shows how recently you used
  it: full while it was used within the hour, shorter the longer it sits. The
  hover card says the same in words (**last used**).
- Closing a file tab with unsaved edits (autosave off) asks whether to **Save**,
  discard or cancel; closing several tabs asks one at a time and stops at a
  Cancel.
- Group tabs: right-click a tab → New tab group… (or Add to group “…”). A
  group folds into one chip in the bar; hover the chip to list its tabs and
  click one to open it. Right-click the chip to rename, ungroup or close the
  group. Groups are saved with the layout.
- Mark a tab: right-click → **Important** (`!`) or **Urgent** (`!!`); pick it
  again to clear. The mark shows on the tab, and the project's pill shows the
  most pressing one with a count — click it to jump to that tab. Marks are
  saved with the layout.
- Mark an agent tab as unread: right-click a tab whose output you have read →
  **Mark as unread**. It lights up as a finished turn again, in the tab bar, on
  the project's pill, in the cockpit and in the phone's agent list, until you
  open the tab again or type into it. While it is the tab in front of you it
  stays dark and lights the moment you look away. The entry is not offered
  while the tab already shows something unread.
- To-do card from a tab (to-do board switched on): right-click → **Create to-do
  card** files a card titled after the tab under its project and opens it. The
  tab then shows ☑ (click to open the card) and the card shows the tab (click
  to go to it). Right-click again to open or unlink the card.

Your layout is saved automatically per project. A popped-out window follows
the main window's zoom unless you give it its own in Settings →
Appearance & layout.

## Find a tab

Press **Ctrl+Shift+A** (also from a focused terminal), or pick `+` →
**Search tabs…**, to search every project's tabs at once. The project on
screen comes first. Type part of a tab's name, or its project's name, to narrow
the list; ↑/↓ and Enter jump to the tab, switching project when needed.
Ctrl+Enter opens it beside the focused subwindow instead. In a popped-out
window the search covers that window's tabs.

The search is the command palette (Ctrl+K) narrowed to tabs: typing `@` at the
start of the palette does the same. Rebind the chord in Settings → Keyboard.

## What comes back after a restart

Shell and Files tabs always return. Agent tabs return when their CLI can
resume: Claude, Codex, Mistral and OpenCode reopen their exact prior
conversation; Gemini, Qwen, Grok, Cursor, Copilot, Antigravity and Muse
continue the project's most recent one. Agents without a resume path (Aider, for one) start
fresh from the `+` menu. Closing a popped-out window closes its tabs for good.

## Archiving tabs

Right-click a tab → **Archive** to put it away without losing it: the tab
closes and waits in the project's archive (**Archive the other tabs** does the
same for the rest of that subwindow). Open the archive from the `+` menu →
**Archived tabs…** or the file panel's **Archive** view, and click a row to
bring the tab back: an agent resumes its conversation, a shell starts fresh in
its folder, a viewer reopens its file. Nothing runs while a tab is archived.
The archive is kept per project across restarts; × on a row deletes it. On the
phone, a card's ⋯ → **Archive tab** does the same, and the **Archived** fold
under the cards lists the project's archive.

## The chat on a wide window

An agent tab's **Chat** uses the pane's whole width: answers as plain text,
your prompts as bubbles at the right, the message box under them and the model,
limits and context left in the line below it. For Claude, context left is the
share of the model's whole window; Claude may compact the conversation sooner,
and a status line of your own can show that nearer mark. Under each answer, the first
button copies it and **→** continues from it in a new chat.

The coloured marks beside the right scrollbar show where files and links
appear in the loaded chat. Click a mark to see nearby edits, reads, file
mentions, attachments, sent files and links. Click a row to jump to its
message or work card. **Diff** shows a recorded edit. The **→** button opens
an available file or asks you to confirm a web address. Use **Show earlier
turns** to bring older events into the strip.

On a wide pane, **In this chat** stands at the right: your prompts in order,
the one you are reading opened onto the headings of its answer, then its
**Files** and its subagents. Files come in coloured groups, each file once:
**Created** (the agent made the file new in this chat), **Changed** (it
edited a file that was already there; both the last edited first, with the
lines added and removed: click the name to open the file, the lines to see
the changes in Diffs), **Read** (it read the file but did not change it)
and **Mentioned** (only named in a prompt, an answer or a shell command).
Created needs the CLI to record that a write made a new file (Claude, Codex,
Gemini); with other CLIs a new file shows under Changed. Each theme has its
own colours. Click a group's name to fold it shut or open
it again; the folded groups are remembered. Click a prompt or a heading to scroll there,
a created or changed file to open the **Diffs** tab at that file, any other file to open
it in **Data**, a subagent to open its conversation. Under them, **Actions**
lists what the agent did through its tools, newest first: the tabs it
messaged (**Messaged** a tab, or all tabs, with the message beside it), a new
name it gave this tab, and any other tool that acts, such as a push. Look-ups
and the reads, edits and commands the other lists show are left out. Actions
starts folded: click its name to open it, and the choice is remembered. Click
an action to scroll to it in the chat. **›**
hides it and the **Overview** button at the top right brings it back; the choice
is remembered. On a narrower pane only the chat shows.

## The file panel

- Click an icon on the edge bar (or press Ctrl+B / ⌘B; Alt+1 also works from a
  terminal) to show or hide the panel; click the active icon to hide it. The
  panel docks beside your work. Auto-hide (right-click the bar, or Settings)
  brings back the reveal-on-hover overlay. It can be resized (drag it narrow to
  close it, double-click the edge to reset) and moved to the left edge.
- The edge rail switches views, and each view's own title row names it and holds
  its actions. In Classic, on narrow windows the panel opens over the
  workspace so a split keeps its width.
- The panel's head is two lines: the project's mark, name and a **⋯** menu, then
  one quiet line of its facts (Git, host, scaffold) as words. Hover the name for
  the project card, right-click it for the project pill's menu. The **⋯** menu
  holds what used to sit beside the name: **Open in <IDE>** (where the folder
  has IDE markers), **Phone access…** (while the Mobile host is running),
  **Hide other projects**, **Remote machines…**, **Disconnect from <host>**
  and **Project settings…**; its last line is the running version and build
  commit. A remote project adds one connection row under the head, in every
  view: **Connected**, **Connecting** or **Not connected** in words, the
  Remote/Local switch, the machine scripts run on, and a **Connect** button
  while the host is down. Subwindows you hide wait in a bar at the panel's
  foot, "N hidden windows": click it to list them (rename, restore, close).
  The Files toolbar's **+** menu holds Import files…, Import folder…, Open in
  file manager and Recent downloads.
- The rail (and the view row of a Files tab) draws the views in three groups with
  a thin line between them: the project's own (**Files**, **Git**, **Remarks**,
  **To-do**, **Diverged**), what is running (**Agents**, **Apps**, **Sessions**,
  **Jobs**) and the app-wide ones (**CLIs**, **Archive**). The number keys 1–9 follow
  that order. A number on a button is something to act on: diverged files, live
  sessions, queued jobs. It shows the panel's last reading and stays off until the
  panel has read it once. A dot is a state: Git's next step, and Agents while one
  of the project's agent tabs waits for your decision (the button's tooltip says
  so in words). Archive has no badge.
- Each view has one title row: its name, a count, then its actions. In the
  docked panel the Files view's row is the breadcrumb itself (**Files** / folder
  / subfolder), and the folder total and the sort move to a thin column header
  under it (Name and Size when the panel is narrow; click a cell to sort).
  **Archive** groups its tabs Today, This week and Older (Older starts folded; the
  search icon opens the filter, the trash icon deletes what is shown, and each row
  has its own Restore). **To-do** groups show a progress bar and "N of M done",
  **Remarks** wrap in full with done ones struck through, and **CLIs** are one card
  per CLI with its usage meters as label, bar and percent.
- The available views include **Files**
  (tree with git markers and a context menu; its 🔍 searches file names and
  contents; in a wide panel the tree shows Git, Modified, Size and Share-of-folder
  columns, and you drag a column header's edge to resize it, double-click to
  reset), **Git** (branches, commits, Git sync; sections fold and the history
  loads 20 commits at a time), **Apps** (tracked external windows),
  **Agents** (see `scheduled-prompts`), **CLIs** (each signed-in agent CLI with
  its plan, usage windows and open tabs; Claude and Antigravity read their
  quota with the CLI's own usage command, Antigravity from its 1.5.29 on),
  **Archive**, **Remarks** and **To-do**
  (when those features are on). A remote project
  adds **Diverged** (the ± sync view), **Sessions** and, with SLURM, **Jobs**.
  Ctrl+click a path link in a terminal to show the file in the Files tree; the
  Sessions view highlights the active tab's session.
- **Git**, **Diverged**, **Sessions**, **Jobs** and **Apps** each start with one
  title row holding the view's name and its actions. **Git** shows the branch
  as a chip, ↑ and ↓ counts against its upstream, the worktree and Fetch /
  Refresh; a dot after the title carries the next step (add, commit, push). Under
  it a line says "Nothing to commit …" when the tree is clean and whether
  commits are still missing from the upstream. In the history, commits the
  upstream lacks have a hollow green dot and "not pushed". The footer's
  next step is the solid button. **Diverged** shows how many files differ and
  **Take newer for all**; a row's arrow says which side is newer (↑ here, ↓ on
  the host, + only here). **Sessions** keeps "End sessions without a tab" and
  "End all…" in a footer, per machine. **Jobs** shows a workspace's remaining
  days as a bar, tinted in its last week with **Extend…**. **Apps** gives each
  tracked window a letter badge.
- Double-click a file to open it in Tabtivity's built-in viewers: PDF, LaTeX,
  Markdown, notebooks, YAML/JSON, tables/CSV, SQLite, images, audio/video,
  code and more. Right-click → **Set default app…** sends a type to an
  external application instead. A file with no built-in viewer opens in the
  system's default app only after you confirm; launchers, scripts, installers
  and files marked executable are not opened at all (on USB sticks, Windows
  drives and network shares, where every file looks executable, only the
  file type counts). The project blob opens files the same way.
- The file panel's **Project settings** dialog holds file hiding rules and
  the **Native Viewers** table (per type: use the built-in viewer,
  autocomplete, completion length, spelling).

## Hiding the panels

The panels auto-hide when the pointer leaves. Toggle them all with **Super**
on Linux desktops that leave that key to the window, otherwise **F9**; on
macOS push the cursor to a screen edge. **F11** toggles fullscreen.

## The root console

Ctrl+Shift+R (or the ✦ entry) opens the root console: a floating window over
whatever is open, with its own tabs in Tabtivity's root folder, independent of
any project. Closing it ends nothing. One-click installs open their terminal
tab here. Agents are opt-in in the root console: turn on an agent's **Root**
chip in the Models & agents menu to offer it there; the **MCP** chip also
gives it Tabtivity's root tools (calendar, board, project list). An agent
docked beside the mail, calendar or to-do window is a root-console tab too, and
shows in the console's strip. See `mail-calendar`, and `root-console` for the
Host session, the tools and their settings.

## The Models & agents menu

The chip-icon button in the status bar hubs local Ollama models (load, unload,
pull, role chips), installed agent CLIs (Default, "+ tab", Root and MCP
chips), **Manage CLIs…**, **Skills library…**, and live CPU/RAM/GPU meters.
Hover it for the quick menu; **click** it to open the **Models** view of the
console window, whose sections are **Local models** (everything the menu shows,
full size) and **Ollama** (install Ollama, model storage, downloads, the
catalog). The **Agents** view next to it holds **Agents & CLIs** (install,
update, remove, plus the same chips), **Usage** and **Skills**. Every entry in
the menu opens its section directly; Escape closes the window.

Once a day, about a minute and a half after start and then whenever a CLI's last check is
a day old, the app asks each installed CLI's release feed (npm, PyPI, GitHub
or the vendor's own) for its newest version. Nothing is installed by it. The
hover menu shows the result beside each agent — *up to date*, *→ 2.1.320*
(click it to open Agents & CLIs, where **Update to …** runs) or *couldn't
check* — and says when the releases were last checked. A newly opened tab of
that CLI shows a card when a newer release is out; **Update…** opens Agents &
CLIs, × hides that release until the next start.
