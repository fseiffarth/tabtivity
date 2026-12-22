---
id: lantern
title: The Lantern interface (lamps, Quay and Beam)
keywords: [lantern, interface, classic, lamp, quay, tide, beam, bloom, threads, calm motion, reduced motion, night, day, waiting on you, needs you, ctrl+k, palette, restyle, look]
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
same. On the phone it is **This device → Interface** (**Same as desktop**,
**Classic** or **Lantern**, and full or calm motion).

**Focus pane** on each tab bar works as in Classic; Focus keeps the Quay in view (see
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
dimmed. With Calm motion, or from a focused lamp with the context-menu key or
Shift+F10, the same four rows open as a plain menu. Esc or a click elsewhere
closes it.

## The Quay

A thin row under the header lists what waits on you, alerts first: an agent
asking, an agent-reported question, an interrupted turn, a schedule proposal, a
finished turn you have not seen, an overdue or due-now alert. Each chip has its
agent's lamp, one line, its age and one action (**Answer**, **Continue**,
**Open** or **Review**); clicking the line opens the whole card, as in the
cockpit's Needs you rail. The count chip and **+N more** open that full rail.
A ✕ on a chip hides it from the row until its tab asks, is interrupted or
finishes again (it still counts); **N hidden** brings them back. With nothing
waiting the row folds to "Nothing waits on you." When an agent starts asking
while its tab is on screen, its lamp flies into the new card.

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
the newest messages and the newest hand-off. The receiving agent's Quay card
shows a "from <tab>" chip. Clicking a thread does nothing.

## The Beam (Ctrl+K)

Ctrl+K opens the same command palette in Lantern's look, with lamps on tab
rows and scope chips **All**, **Files**, **Tabs**, **Actions** and **Ask
Tabby** (the last only while Tabby is on). Typing `>` shows only actions and
settings. Typing `?` and a question, then Enter, opens Tabby and sends the
question to its open chat; with no chat yet it only opens Tabby. Classic's
palette ignores `>` and `?`.

## On the phone

Under Lantern the phone's Home replaces the Needs you list with the Quay as a
**card drum**: the front card whole, the others tilted above and below; swipe
up or down, or tap a tilted card, to turn it. It rolls with your finger like a
picker wheel and slows to a stop on the nearest card. **Answer** and **Open** go to
the tab, **Later** sends a card to the back, **Show all** lays the deck out.
Each project row shows a lamp per agent tab the desktop reports working,
asking, cut off or done. The **Tide** pill under the deck names the time and
what comes next; tap it for a slider through past turns, scheduled prompts,
meetings and due to-dos, then **Go there** or **Back to now**.

Tap a lamp (on Home, a Quay card or a chat's header) to bloom it: **Answer**,
**Open**, **Stop**, **Continue**, each only where the phone offers it. On Home
the bloom also names the tab, rings the lamp with the files the tab changed and
the ones it sent with `tabtivity-send`, and shows the chat's latest turns (scroll
up and earlier ones load as you go) with a field to message the tab: the words
go in as a held prompt at the agent's next idle point. While the tab is asking
a question, **Answer in chat** takes the field's place and opens the question;
in a chat's header, **Answer** scrolls to it. Calm motion lists the same rows in a sheet instead.
