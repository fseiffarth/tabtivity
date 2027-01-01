---
id: lantern
title: The Lantern interface (lamps, Inbox and Beam)
keywords: [lantern, interface, classic, lamp, quay, tide, beam, bloom, threads, calm motion, reduced motion, night, day, waiting on you, needs you, need you, inbox, ctrl+k, palette, restyle, look]
related: [settings-and-appearance, tabs-and-panels, root-console, mobile, assistant]
---

Lantern is a second look for the same window. It changes how agents show up,
not what Tabtivity does: every control and shortcut is where it was.

## Switch it on

**Settings → Appearance & layout → Interface**: **Lantern** (the default) or **Classic**
(the look Tabtivity had before Lantern). It restyles the main window and every popped-out window at
once, in a night or day palette that follows your theme; a custom accent,
corner style or Theme Customizer colour still wins. Back to Classic restores
the old look. **Calm motion** (shown under Lantern) stills the turning rings,
breathing halos and flights; reduced motion in your system settings does the
same. On the phone it is **You → Interface** (in Classic **This device →
Interface**): **Same as desktop**, **Classic** or **Lantern**, and full or calm
motion.

**Focus pane** on each tab bar works as in Classic; Focus keeps the top bar in view (see
`tabs-and-panels`).

## Lamps

Agent, local-model and shell tabs, in the tab strip and in popped-out windows,
show a lamp instead of the status mark: a turning dotted ring while the agent
works, an amber flame while it asks, a green dot when it finished and you have
not looked, a square core when its turn was interrupted, a square lamp for a
shell. A presentation (deck) tab shows a still lamp with a screen symbol, so
it stands out in the strip; it has no states. Each project pill shows the
lamp of its most urgent agent.

**Hold a lamp** for a moment, or right-click it, to open its **bloom**: four
choices around it — **Answer** (above), **Open** (right), **Stop** (below;
interrupts the running turn like Esc in its terminal) and **Continue in…**
(left; the Continue in a new session dialog). A choice that cannot act is
dimmed. Near a window edge the bloom moves inward, so all four stay in view.
With Calm motion, or from a focused lamp with the context-menu key or
Shift+F10, the same four rows open as a plain menu. Esc or a click elsewhere
closes it.

## Need you, and the Inbox

The top bar has one button with the number of agents waiting on you (asking, an
agent-reported question, an interrupted turn, a schedule proposal) and **need
you**, followed by the next of them that is not already on screen, with
**Answer**, **Continue** or **Open**. The button opens the side panel's Inbox;
with no side panel it opens the Needs you list as a popover. It is gone while
nothing waits and while an Inbox is open. It takes the place of the earlier row
of chips under the header.

The **Inbox** view is the first icon on the side panel's rail, with the same
number on it. It is app-wide: the cockpit's whole Needs you list, over every
project. It has no number key; the other views keep theirs.

In the cockpit window, the Now page is called **Inbox**. Beside the selected
agent's chat (under it in a narrow pane) it lists what the agent waits on (the
command, or the tool and the file), the files its conversation changed and its
last command. Parts the agent's record does not hold are left out, and tabs on
a remote host show none of it.

## Menus

Under Lantern these menus list the same entries under headings: the project
strip's **+** (Add, Import, Export), the project search (Open projects, Tags,
Boxes, Other projects), Ctrl+K (Agents and tabs, Projects and boxes, Files,
Settings, Do) and a tab's right-click menu (This tab, Organise, Close).

## Threads

A thin line under the tab strip joining the lamps of two agent tabs of the
shown project means they messaged each other through the tab messaging tools
in the last ten minutes, or that one was continued in another CLI in the last
thirty. A short line drops from each lamp to the rail, and a small arrowhead
under a lamp marks the tab that received (both ends when both wrote). A
hand-off is dashed. The rail fades as the messages age, and several threads
run in separate lanes so they never cross. When one of the two tabs is
scrolled out of the strip, the thread runs to the strip's counted arrow on
that side.

Point at a linked tab to bring its threads forward: the others dim and the
partner tabs' lamps get a soft ring. Point at a thread itself for a card
naming the two tabs, the way the messages went, how many and how long ago,
the newest hand-off and every message still kept between the two, newest
first. Move the pointer into the card to scroll the list, and click a message
to unfold it: its whole text, when it was sent, whether it was read and which
message it answers. Click it again to fold it. The card closes when the
pointer leaves it. Clicking the thread's line itself does nothing.

## The Beam (Ctrl+K)

Ctrl+K opens the same command palette in Lantern's look, with lamps on tab
rows and scope chips **All**, **Files**, **Tabs**, **Actions** and **Ask
Tabby** (the last only while Tabby is on). Typing `>` shows only actions and
settings. Typing `?` and a question, then Enter, opens Tabby and sends the
question to its open chat; with no chat yet it only opens Tabby. Classic's
palette ignores `>` and `?`.

## On the phone

Under Lantern the phone's bar has four sections:

- **Inbox** opens first. Four counts at the top jump to their list: **Needs
  you** (agents asking you something; **Answer** opens the chat at the
  question), **To review** (marks waiting for you, turns that were cut off,
  with **Continue**, and finished tabs you have not opened on this phone),
  **Running**, and **Today** (mail, to-dos and meetings; ✓ resolves one). The
  number on the Inbox button counts the agents that are asking.

  Where the desktop can read the question, the card shows it, and you can
  answer without opening the chat: a Claude permission to run a command shows
  the whole command, and it and a single-choice Claude question get one button
  per answer. Before typing anything the desktop checks that the session still
  asks exactly that; if not, the card says the question changed. Everything
  else (file edits, several questions, tick lists, typed answers, a command
  too long to show whole or with hidden parts, other agents, an older or closed
  desktop) offers **Open chat**.
- **Projects** is your project list. Each row shows a lamp per agent tab the
  desktop reports working, asking, cut off or done.
- **Tools** holds Mail, To-do, Calendar, Tabby, Favorites, Agents (every agent
  tab in one list), the root console if this phone may open it, and
  **Desktop**: send a file, local models, the agent CLIs' limits.
- **You** holds this phone's own settings and the app's version.

**New agent** in the Inbox header asks which project, then offers its agents.

**A phone held sideways** puts the four sections on the left edge and
**Search** and **New agent** on the right edge, with the page between them. A
chat still takes the whole screen.

**A tablet in landscape** shows the sections, the list and the chat side by
side: tap a row to open its chat beside the list, tap another to swap it, and
close the chat to be left with the list. The sections change the list while the
chat stays; with the chat's overview or files open, the list narrows. The
panel button beside the chat's back arrow hides the sections and the list, so the chat
takes the whole screen, and brings them back; the tablet remembers it. Turning
the tablet keeps the chat and what you have typed.

🔍 finds a project from any section. The phone's back returns to the Inbox
before it leaves the app. The **Tide** pill at the end of the Inbox names the
time and what comes next; tap it for a slider through past turns, scheduled
prompts, meetings and due to-dos, then **Go there** or **Back to now**.

A project's screen has four tabs: **Agents**, **Files** (search, the file
browser, what agents sent you), **Git** (branch, worktrees and branches, plus the
Board) and **Markups**. **New agent** and **Shell** stay at the bottom: a tap on
New agent starts your default agent, a hold lists every choice. A tab card's ⋯
groups its rows under **This chat**, **This tab** and **End**.

In an agent's chat the header switches between **Chat** and **Terminal**, with
⋯ for the view menu's other rows. While another agent is asking or working, a row
of named lamps stands under the header: a tap switches chat, and the ringed lamp
is the chat you are in. Two lamps share the row, each with its state beside it.
Held sideways, those lamps move to the left edge with
their state, and while the agent asks, the question stands on the right, over
**Dictate** and **Send**. Turning the phone keeps what you had typed.

Tap a lamp (under a project or in a chat's header) to bloom it: **Answer**,
**Open**, **Stop**, **Continue**, each only where the phone offers it. Under a project
the bloom also names the tab, rings the lamp with the files the tab changed and
the ones it sent with `tabtivity-send`, and shows the chat's latest turns (scroll
up and earlier ones load as you go) with a field to message the tab: the words
go in as a held prompt at the agent's next idle point. While the tab is asking
a question, **Answer in chat** takes the field's place and opens the question;
in a chat's header, **Answer** scrolls to it. Calm motion lists the same rows in a sheet instead.
