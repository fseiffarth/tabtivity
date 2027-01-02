---
id: mobile
title: Tabtivity Mobile (phone companion)
keywords: [mobile, phone, linked desktops, several computers, project docs, send now, files, project files, read-only, upload, search files, markup, remarks, pdf, markup_ask, questions about marks, markup_done, tailscale, pair, pairing, remote control, pwa, revoke, push, notifications, reminders, agent, question, not connecting, stuck, force stop, version]
related: [pdf-and-markup, scheduled-prompts, server, local-models]
---

Tabtivity Mobile is a small companion web app for your phone. It shows the
projects you opted in, their agent tabs (and shell tabs, if you allow them),
and one tab at a time as a live terminal you can type into — plus a to-do board, read-only mail and a
calendar, and — if you allow it — a look at your projects' files, and a
way to add files from the phone to them.
It is a remote control, not a phone-sized Tabtivity: no editor, git, browser or
settings.

## Requirements

- Tailscale on this computer and on the phone. The app is reachable only over
  your own private tailnet, never from the public internet.
- A Tailscale Serve HTTPS root handler proxying to Tabtivity's loopback port, with
  Funnel off. Tabtivity checks this and refuses to start otherwise, saying what is
  wrong.

## Set it up

Until Mobile is set up, clicking the Mobile indicator in the status bar opens a
**Set up Tabtivity Mobile** guide with these same steps and a button for the
Tailscale command.

1. **Install Tailscale on this computer** and sign in. Tabtivity itself only
   ever listens on loopback; Tailscale carries the phone's connection.
   Where Tailscale is missing, **Install Tailscale** (in the guide and in the
   setup fold of Settings → Mobile) installs it in a terminal tab: on Linux it
   runs Tailscale's install script and shows a sign-in link, on macOS it
   installs Tailscale's package and opens the app (allow its network
   extension), on Windows it installs through winget. Signing in is up to you.
2. **Install the Tailscale app on the phone** (or tablet) and sign in to the
   same tailnet.
3. **Publish Tabtivity privately with Tailscale Serve.** On this computer run
   (8742 is the default port; use yours if you changed it in Mobile
   settings):

   ```
   tailscale serve --bg http://127.0.0.1:8742
   ```

   The guide's **Set up in terminal** button runs it for you in a root
   terminal after asking. It takes over Tailscale Serve's HTTPS root (`/`), so
   check `tailscale serve status` first if something else is already served
   there. If Tailscale asks for approval or HTTPS setup, finish it in the
   browser it opens. Use Serve, never Funnel.
4. **Turn Tabtivity Mobile on.** Open **Settings → Remote & mobile → Mobile**,
   press **Detect Tailscale Serve settings**, check the computer name,
   loopback port and origin it fills in, then switch Mobile on. Tabtivity checks
   the Serve mapping before it starts the host.
5. **Choose what the phone may open.** Under **Project access**, switch on the
   projects and boxes the phone may reach. All start off. Every project type
   can be switched on (see below for what a remote, container or VM project
   shares). A switch turned on reaches **all
   phones**, including ones you pair later; to limit it, press the
   **All phones ▾** button beside it and pick **Only these phones**, then tick
   the phones. The side panel's phone button opens the same choice.
6. **Add the phone.** Press **Add device** (Settings → Mobile, or the status bar's
   phone menu): it makes a one-time pairing code and shows it as a QR code.
   Scan it with the phone's camera (Tailscale must be connected there); the
   page opens with the code already filled in. Name the phone and pair. The
   code can also be typed by hand. It is valid for five minutes. Never send it
   by chat, e-mail or screenshot.
7. **Optional: install it as an app.** Add the page to the Home Screen
   (iPhone: Share → Add to Home Screen; Android: browser menu → Install app or
   Add to Home screen). On iPhone this is needed for notifications.

On Windows there is no tmux, so by default the phone cannot open this
computer's terminals or agent tabs. Turn on the experimental **Windows session
host** (Settings → Mobile, **Turn on**) and agent tabs run in a background host
the phone can attach to; shell tabs still run in the window and stay off the phone.

An agent tab that was already running when you switched access on has no
terminal session for the phone to attach to yet. Tap it on the phone and the
desktop restarts it in one, resuming its conversation; that waits until the
agent is idle, and a tab that cannot resume its conversation (a local-model,
sign-in or cloud tab) is reopened on the desktop instead.

### Remote, container and VM projects

Any project type can be shared. A **remote** project gives the phone its agents
that run on this computer (the default for agents) and the files of its local
mirror, and you can start an agent from the phone, which runs in the mirror;
the phone shows no git dot or "uncommitted changes" card for it.

Its tabs that run on the remote host (or on one of its worker hosts) are listed
too, marked **on host**. The phone reaches them through the desktop's own
connection to that host, so they open only while the project is connected on
the desktop (and for up to ten minutes after the desktop lets go of the
connection); the phone never logs in to a host itself and never asks for a
password. While the desktop is not connected, such a tab says "Connect this
project on the desktop to open it", and an open one closes with that line.
Shell tabs on the host follow the **shell tabs** switch, as local ones do. A
host tab is only typed into: sending a file from the phone or the desktop,
**Send to agent** of a markup and **Sign in** are not offered on it (they work through
the project's inbox and this computer, which the host cannot see), and with no
window open its schedules are not offered either. Recaps fall back to the
screen for it, and its Chat on the phone has no conversation to show — use
**Terminal** — though the desktop's Chat can read a host session's transcript. A tab on the host
has a session to attach to only while the project's **Persistent sessions
(tmux)** (its pill's menu) is on, the default.

For a remote project the project's menu has **Diverged**: the files whose local
copy and host copy disagree, and new local files, with a compare on tap. Taking
**Use host** or **Use local**, **Upload** and **Delete** need **Phone may resolve
diverged files** (Settings → Mobile, off by default), the desktop open and
connected to the host; each asks first and the desktop re-checks every file
before it acts. Merging stays on the desktop.

To start an agent on the host instead of in the mirror, pick the machine in
the ＋ sheet's **Runs on** dropdown: **Desktop (local copy)**, the primary host,
or a worker that holds the code. A machine the desktop is not connected to is
greyed out — connect it in the project on the desktop first. With a machine
picked the sheet offers the plain agents only (worktrees, cloud sessions,
local models and API-key agents run on this computer), and the new tab opens
as an **on host** tab. The dropdown needs the desktop window open and the
project's persistent sessions on.

A **container** or **VM** project is
listed on the phone with its tabs that run on this computer; the tabs inside the
container or VM reach the phone in a later version. A VM has files on the phone
only if you set up a local mirror for it.

### Which phones see a project

With two or more phones paired, a project or box can be limited to some of
them. A phone left off the list does not see the project at all: not in its
list, not by an old link or notice (it reads "no longer shared"), and it gets
no notifications for its agents. Taking a phone off while it has one of the
project's terminals open closes that terminal within a few seconds. Prompts
it already queued and schedules it made are not cancelled.

A box's own list decides which phones see the tabs opened in the box, in
member folders too; a member's list is about the member's own tabs.

At least one phone stays ticked; to reach no phone, turn the project's access
off.

### The root console on a phone

**Root console on the phone** (Settings → Mobile) lets a paired phone open
root-console tabs and start shells and agents there; the console opens from the
logo at the top left of the phone's start page. It is off for every phone until
you pick the phones with the button beside the switch. Approving or rejecting
what a root agent proposes stays on the desktop. In the list of paired phones,
each has a **Shells** button (that phone may list and open shell tabs; shells
stay off for every phone while **No shells on the phone** is on) and can be
renamed.

### Boxes

A box is one entry on the phone, with every terminal opened in it. A tab that
runs in one of the box's members wears that member's name beside its title; a
tab in the box folder wears none. The ＋ sheet of a box has a **Start in** row:
the whole box, or one member, whose folder the new shell or agent then starts
in; ＋ remembers the last pick for that box on this phone and names it. The
box's own switch and phone list decide what the phone sees, member names
included, also of a container a box tab runs in; a member's own switch is not
asked. Some members cannot be picked and are only counted in the sheet: one on
a remote host only, a VM, a project set to Local models only, and a container
(a box tab runs on this computer, not inside the container). A remote project's
local copy is a place. Files sent from the phone to a tab in a member go to
that member's inbox, which is where the tab's agent looks.

### Tags

A project's tags (set on the desktop: right-click a pill → **Tags…**) show on
Home as a coloured dot each after its name. When any listed project has a
tag, a row of tag chips stands under **Projects**: tap one to list only the
projects carrying it, tap it again for all of them. The filter is this
phone's and lasts until you leave Home. Home's search finds a project by a
tag as well as by its name; start the query with `#` to search tags only.

### Finding a tab

🔍 finds tabs as well: on the start page in every project the phone may open,
in a project in that project alone, where they stand above the files. Type
part of the tab's name, or its agent's session id (the first eight characters
are enough; the id of the conversation the tab is in now works, and so does
the one it was opened with). Tap a result to open the tab. Only open tabs are
found, not closed or archived ones. The ids are compared on your computer and
are never sent to the phone.

### A new project from the phone

Tap **＋** beside **Projects** on the start page and give the project a name.
Tabtivity creates it on your computer as a new, empty folder in its projects
folder (the folder is named after the project, as **Folder:** shows), set up
the way the desktop's New project sets one up. It is shared with this phone
only, starts active, and opens on the phone right away. Nothing is imported,
and the phone cannot pick another folder; a name whose folder already exists
is refused. Works with the desktop window closed.

### How Settings → Mobile is laid out

The page reads top to bottom: the on/off switch with the host's state, **Add
device** and **Lock down now** (and the Tailscale Serve setup, until the host
works); **Paired devices**; what phones may do, in three cards (**Mail on the
phone**, **Files on the phone**, **Consoles and agents on the phone**); then
**Project access** and **Box access**. **Advanced options** at the foot holds
what is rarely touched once a phone is paired: the Tailscale Serve setup after
it works, **This computer** (keep running when closed, the browser on this
computer), **Linked desktops** and **Connect to a server**. Settings search
opens that fold for you.

## Using it

This describes the Classic interface. Under Lantern the same things are spread
over four sections, Inbox, Projects, Tools and You (see `lantern`).

- At the top of the start page, three tiles count your agent tabs: **Waiting**
  (asking you something or cut off), **Working**, and **Done** (finished, not
  yet opened on this phone). Any tile opens the **Agents** view, every agent
  tab in one list. **Needs you** below lists the waiting and finished tabs,
  then your mail, to-do and calendar alerts (✓ resolves one); **Show all**
  opens the rest in place. Your active projects follow — drag ⠿ to arrange
  them; the button beside **Projects** switches between a list, a grid and
  boxes. In the header, 🔍 finds any project with Mobile access, and their
  tabs by name or session id, and ☆ opens
  your Favorites; ‹ or the phone's back comes home. **Desktop** at the bottom
  sends a file to the desktop and manages local models. The phone's own
  settings, and the version of the phone app, are behind ⚙ (**This device**).
- In a project, **＋ New tab** floats above the bottom bar. Tap a tab card to
  open it; its model opens the model picker, ◷ (shown once the tab has
  scheduled prompts) lists them, ✕ closes the tab — as does swiping the card
  to the left — and ⋯ holds **Rename**, **Colour**, **Scheduled prompts**,
  **Subagents** and **Close tab**. Under the cards, **Recently closed (n)**
  unfolds to reopen one, and **◷ Collected prompts** opens the project's
  prompts. The hint line under the cards goes for good once you tap its ×.
- **Switch project** without going back to the list: in a tab or on a project's
  screen, draw a circle with two fingers (or twist them). A wheel of your
  projects opens, the one you are in at the top and the ones you were in last
  next to it, clockwise. Keep turning to choose. The wheel stays open when you
  lift your fingers: tap a project, or the middle for the chosen one, and you
  land in the tab you last had open there, or on its project screen. **Close**,
  Back or a tap beside the wheel leaves you where you are, and **All projects**
  opens the search. With one hand, tap the project's name under the tab's name,
  or the ring button in a project's header, then tap a project or slide your
  thumb round the ring. With Calm or reduced motion the wheel is a list. On
  these screens two fingers no longer zoom the page; pictures, PDFs and
  Mark up still zoom.
- Attaching to a running tab keeps working while the desktop Tabtivity is closed
  or restarting.
- **Keep running when Tabtivity is closed** (off unless you turn it on) leaves
  the Mobile host up after you quit, so the phone, scheduled prompts and
  reminders go on with no window; open tabs still close on quit. Tabtivity
  asks once, at the first start with Mobile on; the switch is in the status bar's
  phone menu and in Settings → Mobile → Advanced options.
- Creating a new tab from the phone needs Tabtivity up, or the switch above
  on. With no window open, the phone's ＋ still starts a shell, a plain
  agent or a project's **Cloud sessions** (New / Open existing); a mode, a
  worktree, a local model or a sign-in waits for the window.
- A paired phone types into a terminal exactly like your keyboard: keep agent
  approval modes conservative while Mobile is on.
- An agent tab opens as a **Chat**: the conversation as messages, a text box
  to write the next one, and the agent's questions as buttons to tap. The
  pill at the top right names the view on screen; tap it to switch to
  **Terminal** (the real terminal) and back. Chat shows the agent's stored
  conversation, for Claude, Codex, OpenCode, Copilot, Meta Muse Code, Cursor
  and Antigravity tabs only (Mistral's conversation is not read yet, so its Chat
  is dimmed). Every other CLI (Gemini, Qwen, Kimi, Aider, …) has no Chat: its
  tab opens in Terminal and stays there. A shell
  tab has no conversation, so its pill offers **Reader** (the screen as text)
  and **Terminal**. The desktop offers the same chat on its agent tabs (help
  topic `agent-clis`).
- **Terminal** on the phone shows the session at the phone's width: the lines
  the desktop's wider window wrapped are joined and wrapped again to fit, so
  nothing runs off to the side. Colours, indentation and frames stay as the
  terminal drew them; a rule across the desktop window is cut to one row. Swipe
  up and down to scroll; it follows new output while you are at the bottom and
  stays where you are once you scroll up (**Jump to latest** brings you back).
  Text can be selected and copied. **Show earlier output** at the top adds older
  lines. A full-screen program (an editor, `htop`, an agent's full-screen view)
  still shows the real terminal screen, which you pan with a finger.
- A prompt sent while Claude Code, Codex or OpenCode's mini view is still busy
  waits in the agent's queue, and its bubble offers **Send now** and **Cancel
  and edit** (the keyboard's K and L). **Cancel and edit** takes the queued
  prompts back into the text box. **Send now** on Claude Code presses Claude's
  own send-now keys (Ctrl+X Ctrl+S): the queue joins the running turn at once, a
  command still running moves to the background instead of being killed, and a
  turn that has not answered yet keeps its prompt. On Codex the queue joins the
  running turn and is taken in at the agent's next step, nothing is stopped. On
  OpenCode it stops the turn so the queue goes at once. It does nothing once the
  agent has already taken the queue up.
- In the chat's box, **＋** adds a photo, a file or an `@` project file (hold an
  added one to look at it before you send). **Clear** starts a new
  conversation, with **Undo** for a moment afterwards; while the agent is still
  working the new conversation starts when its turn ends. A plain tap on send
  queues the message while the agent works; **hold** send to stop the agent's
  turn and send at once. A suggestion for the next message (Claude's own, or
  one a local model wrote for the **Suggestions** role) is filled into the box
  greyed, with a chip naming its source: send it as it is, or tap the box (the
  suggestion is then selected) and type over it. Tap the model to switch it (while the agent waits on a question or a first-run step, answer that in the Chat first); for a CLI that
  supports it, the effort is set in the same sheet. While the terminal asks for
  a password, the box becomes a password field that hides it and keeps no draft.
- Sending **/resume** (with a few words to find the one you mean) opens **Resume
  a chat**: the earlier conversations of this folder, newest first, to continue
  in this tab. Desktop Tabtivity has to be open; where the sheet cannot list
  them it offers to send the CLI's own command instead.
- Tap a message to copy all of it or hear it read. To copy only part of it,
  hold the text, drag the handles and press the phone's own **Copy**; with a
  mouse or trackpad, select the text, right-click it and choose **Copy
  selection**.
- **Hold** a file card in the chat to **Save** or **Share** the file (a file
  sent in this chat can be deleted there too). Every code block and shell
  command in the chat has a copy button in its top bar. Math in answers is
  typeset like on the desktop. A tab card's ⋯ also has **Files** (every file the
  conversation named or changed), and the chat's index lists the
  session's shell commands, running and done, with paths cut to their last part
  and secrets hidden. A card's colour tints the whole card.
- The chat menu's **Hands-free** sends your dictation when you pause and opens
  the mic again once the answer is over. With the mic open, say "Tabby
  navigate" (your assistant's name), then a project, a tab or "the done tab":
  the phone moves there. The words you speak appear live in the box, and a
  spoken "scratch that", "replace", "correction" or "clear" edits the draft (see
  `talking-to-an-agent`).
- A question Codex asks while it works on is a card you can answer at any time:
  tap an option, or **Your answer…** to type one. A prompt you send meanwhile
  makes Codex take the question out of its own list; the card's answer then goes
  as a prompt that names the question.
- Over the chat, **Files (n)** lists every file this conversation carried, in
  groups: **Sent by the agent**, **Changed by the agent** and **Mentioned in
  its answers** (with Project files on the phone on), then **Sent by you** —
  each with a line saying what it holds, newest first; tap one to open it.
  Files from an earlier conversation of the same tab are not listed, nor are
  files that changed while one of its commands ran that does not name them —
  another agent's edits in the same folder, as a rule; those are in Diffs. It sits
  beside **Subagents (n)**; one list opens at a time.
- A file the agent sends shows in the chat at the end of the turn it was sent
  in, after the agent's last answer, not between its steps.
- A PDF or picture in an agent tab's viewer has **Mark up**: draw on it and
  **Send to agent** sends the marks to that tab. Marked from the project screen's
  files, Send to agent opens a new tab of your default agent; its **Open tab** shows
  that tab's chat with a bar over the text box that brings your marks back.
  The view stays open — the sent marks
  dim, a pill says what the agent is doing, you can keep marking (the next
  send sends only the new marks), and once the agent is done and the PDF
  changed, the rebuilt file loads under your marks on its own (turn that off
  in the palette's ⋯ → **Reload when the agent finishes**; then **Reload PDF**
  does it). Each marked page goes to the agent as a picture with your marks
  drawn on, together with the words each mark is on and — for a project PDF
  built with SyncTeX — the source line they come from, so a plain correction
  needs no hunting. The sent marks stay until you erase
  them, so you can check each change. By default the agent makes the changes
  at once, rebuilds and sends the PDF back; once it is done the pill offers
  **Undo**, which lists the files it would put back and, on **Undo**, puts
  them (and the PDF) back as they were before the round, reloads the PDF and
  tells the agent — it refuses, changing nothing, when one of those files was
  edited since. Only files inside the project folder go back; files changed
  elsewhere in the same repository are left as they are, and the phone says
  only how many (their names can belong to another project). Where no undo can be kept (not a git repository, a remote
  project, a picture, too many untracked files) the pill says so and the
  agent first only lists the changes; tap **Make these changes** to let it go
  ahead. Home → ⚙ This device → **Mark up prompt** has the **Apply marks
  directly** switch (off: always list first), both prompts, and a slider for
  how often it asks you about a mark, from **Ask always** to **Never ask**. A pen (Apple Pencil, a stylus) needs no
  **Mark up** tap: touch a page with it and it starts marking, as in the
  phone's own Markup and Notes; fingers still scroll. A PDF the agent sent
  from inside the project opens as that project file while **Project files
  on the phone** is on, so it shows the same marks wherever you open it —
  the chat, the 🖼 gallery or the 📁 drawer. The palette's ⋯ has **Clear
  page** and **Clear all marks** (Undo brings them back), and ↑ ↓ at the
  right edge jump to the previous or next mark of a PDF. ⋯ → **Each send
  to a new subagent** (off by default) has the agent pass every round to a
  new subagent of its own and be free again at once, so rounds run side by
  side instead of one after the other — for agents that can start subagents,
  such as Claude Code; others do the round themselves. Home → ⚙ This device →
  **PDFs open in** picks how a PDF opens: **Automatic** (marking once you draw
  with a pen only, or while marks wait to be sent; reading otherwise),
  **Reading** or **Mark up**. The desktop's PDF viewer has the same **Mark up**
  for local projects, with its own prompts in Settings → Agents → **PDF markup**
  (and the switches for loading a rebuilt PDF under your marks by itself and
  for handing each send to a new subagent).
  When a mark leaves the agent a choice it can ask you right there (see
  "The agent's questions about your marks" below).
- **No shells on the phone** (under **Project access**, on by default) keeps
  the phone to agent tabs: shell tabs are left off its lists, an open one
  disconnects within seconds, and **＋** offers no shell. Switch it off to
  see and open shells from the phone — they run as you, with no agent's
  permission prompts in between.
- **Desktop pictures on the phone** (under **Project access**, off by
  default) lets the composer's **＋ → Desktop** list this computer's
  clipboard picture and newest screenshots, downloads and pictures, and copy
  one into the project's inbox, where the project's agents can read it. Off,
  the phone shows no **Desktop** tile. These are your folders, not the
  project's, so a lost phone does not reach them unless you switch this on.

## On an iPad or a wide screen

From 700 px wide the phone app switches to a tablet layout: rounded cards,
Home's **Needs you** as a row of tiles and the projects in a two-column grid
(until you pick a layout yourself), and a project screen with its agents and
files as sections. In landscape (1000 px and wider) Home's project list stays on
the left and the chosen project opens on the right. The agent chat gets a
centred column with a floating composer; in a project with two or more tabs
(not Tabby's chat), landscape adds a **Tabs** rail on the left (a tap opens
that tab; fold it to small tiles, and it is folded under 1120 px) and, upright,
a row of tab chips under the header. In landscape a session overview on the
right (opened by the header's panel button) lists the running subagents, the
prompt queue, the conversation's files and links, and a file opens in a pane
beside the chat instead of over it. A phone, even on its side, shows none of
this.

In landscape the project's files stand beside the chat, and an open file beside
its folder. The **Full screen** button (two arrows, at the top of the files and
of an open file) gives them the whole screen, and **Side by side** brings the
chat or the folder back next to them. The choice holds for all files and is kept
on this device.

## Steering with a keyboard

With a Bluetooth keyboard on the phone or iPad, the same navigation mode as on
the desktop works without touching the glass. A phone with no keyboard shows
nothing new. The first time a hardware key is pressed, a small tip names the
chord once.

Press **Shift+Space** to turn it on, or **Alt+Space** from anywhere, text fields
included (some Android keyboards use Shift+Space to switch language). A bar at
the bottom reads *Steering* with the level ladder
Projects › Tabs › Inside the tab, the keys of the level you are on, and a
single line for messages such as "No tab waits on you". **H** folds the bar to
one line. The cursor is an outline on a row of the list. Shift+Space or Alt+Space
again, **Space**, **Esc** (outside a sheet) or a tap on the screen leaves the
mode. **E S D F** work as the arrow keys throughout.

| Level | Keys |
|---|---|
| Projects, Tabs, Mail, Calendar, To-do | **E / ↑**, **D / ↓** move the cursor; **S / ←** goes back; **F / →** or **Enter** opens the row; **H** folds the bar |
| Projects, Tabs, Inside, Mail, Calendar, To-do | **Q / R / X** open the next tab that waits for an answer / is working / is done, in any project (Shift: previous); **Backspace** returns to where you were; **M C T** open Mail, Calendar and To-do; **/** goes to Home's search |
| Projects (Home) | **N** a new project; **1-9** open project N |
| Tabs (a project) | **N** or **+** the new-tab button; **W** closes the tab after asking (**Y** or Enter confirms); **.** the card's menu |
| Inside a tab | **E / D** scroll the chat or terminal (Shift: a page); **F** jumps to the latest; **S / ←** back to the tab list; **H** folds the bar; **1-9** answer the agent's question on screen; **K** Send now / **L** Cancel and edit for prompts still queued in the chat; **I** puts the caret in the message box |
| A sheet or menu on top | **E / D** walk its controls, **Enter** presses one, **S / ← / Esc** close it, **Y** confirms a confirm |

Typing is never taken from you. While the caret is in a text field, every key
types, except **Esc** (back to steering) and the two chords. In the message
box, **Enter** sends as usual and steering resumes. A free-text answer
(Claude Code's "Type something" row) works the same: the digit opens its
field and the keyboard is yours until Esc.

Some views keep their own keys, so steering steps aside: the file library and
the viewers (including Mark up). While one is open the steering bar hides, so
the view's own bottom bars stay in reach, and it comes back when you close the view. The Mail,
Calendar, To-do and Tabby screens are walked control by control. The favourites
page has no rows for the cursor yet. The phone uses the default keys; rebinding
in the desktop's settings does not reach it.

## The agent's questions about your marks

When a mark is ambiguous ("does this arrow move the paragraph or the
figure?"), a local agent tab (a Local Model tab only with the **MCP**
chip on) can ask you with its `markup_ask` tool instead of in its
chat. The questions show in the markup view of that tab's PDF:

- On the desktop, as a card over the page while marking is on; **×** puts it
  away into the bar's **Agent** panel.
  With marking off, the **Mark up** button is underlined while a tab asks
  about the PDF, and opens the bar on that tab. While you mark for one tab
  and another asks about the same PDF, the bar names it: **Show its
  questions** switches to that tab.
- On the phone, as a card at the top of the markup view ("The agent asks ·
  2"), which also shows while you only read the PDF. While a question is
  open, the tab's Chat shows a line "The agent asks about …" naming the
  file; **Open** opens it when the agent sent that file to the phone, or —
  with **Project files on the phone** on — when it is a file of the project.
- Each question gets a numbered pin (`?1`, `?2`…) on the page, at the words
  it is about. Tap the pin to find the question, or **Show on page N** to
  find the place.
- Several questions show one at a time: **‹** and **›** turn between them
  (`2 / 4` says where you are), and a pin turns to its question.

Tap an option to pick it, then tap **Send answers** — a tap alone never
answers, so a pen stroke that lands on the card can't. **Send answers** waits
until every question has a pick. **Other…** lets you type
your own answer (tap it again to clear it). **Answer in chat instead** closes the questions so you can
reply in the tab. Your answer is typed into the tab as your next message (it
waits in the queue if the agent is still busy), and the card goes away on
the desktop and the phone. If it could not be sent, the questions stay open
so you can try again.

A newer question from the same tab replaces the open one. The desktop must be
running: with it closed, the phone shows no questions. Remote, VM and
container tabs don't have the tool. It is on by default; turn it off in
Settings → Agents → Manage CLIs, under Advanced: **Let project agents ask
about your PDF marks** (new tabs no longer get the tool; tabs already open
are told it is off when they ask).

## Marks the agent has done

The same tabs can tick off the marks they have handled (their `markup_done`
tool), after making the change a mark asks for. Ticked marks that sit
together — one remark, however many pen strokes it took — share one green
**✓** at their top-right corner, on the desktop (while **Mark up** is on) and
on the phone, and a line under the round's status says **n done · Approve
all**. Tap (or click) a **✓** to approve that remark: its marks leave your
marks. **Approve all** approves every ticked one. Nothing is removed without
that tap — a tick only offers it — and **Undo** brings approved marks back.

On the phone, **Send to agent** sends every unsent mark of the file at once.
The speech bubble beside it adds a **message** to that round (it is shown as set
once it holds text, cleared when the round is out, and kept if sending fails).
**⋯ → Marks** lists the marks by page and, for the sent ones, by round: a row
scrolls to its mark and selects it, ✕ removes it. Undo and Redo name the step
(**Undo draw · page 3**), and a tap on the toast that follows goes to that page.
A typed note is selected by a tap, moved by a drag and edited by a tap on the
selected note, right where it is drawn. Every round you send on a file stays listed under **Agent → Rounds**
(newest first, each with its marks, how it ended and its own **Undo**, offered newest first); a round sent while
the one before was still at work joins it, and one **Undo** puts both back.

To run the next round on another model, tap the model chip (**Opus ▾**) beside
the agent: in the desktop's markup strip, or in the phone's header while
marking. It opens that tab's own model list.

- The badges show only while **Show sent marks** is on.
- On the phone a **✓** that just appeared ignores taps for a moment, so a pen
  stroke on its way can't approve it; a double tap approves one mark.
- Ticks last as long as the agent's session, at most a day: when they go,
  the **✓** goes, never the mark. Undoing a round's changes clears its ticks.
- The **✓**s, the rounds and the questions belong to the file's markup, so
  they show wherever you open the file — the agent's chat, the file browser,
  the 🖼 gallery or the **Markups** list — on the phone and on the desktop.

## Markups on the phone

A file's marks are its **markup**, one per file for the whole project
(see [PDF viewer and marking up](pdf-and-markup)): the phone and the desktop
show and change the same marks, rounds and ✓s, and a change made on one
shows up on the other within a few seconds. Drawn while the phone has no
link, marks stay on the phone ("Not on the desktop yet") and are sent once it
answers. **⋯ → Finish markup…** ends it for every device after asking; when
the last ticked marks are approved it ends by itself ("Markup finished") and
the file stays open to read.

Every open markup of a project is in one list, with several ways in:

- The project screen shows up to three markups among its cards, the ones
  that need you first, and **All markups (n)** opens the list. Each row says
  in at most two facts what it needs ("1 question · 3 done", "Paper review
  is working", "4 not sent"); its **⋯** has **Open**, **Go to the chat of
  "…"** and **Finish…**. A file the phone may not open (project files
  switched off) is dimmed: **Open it on the desktop**.
- The list's sections: **Needs you** (a question, or marks the agent ticked),
  **With an agent**, **Drafts** (marks not sent yet) and **Sent**.
- The project drawer (and a tab's drawer) has a **✎ Markups** row that says
  how many wait on you.
- With more than one markup open, the file name at the top of Mark up is a
  switcher (**paper.pdf ▾**): pick another to switch in place. Back still
  returns to where you opened the first one.
- A markup opens on the spot that needs you: the first question, then the
  first ticked marks, then the first mark not sent, else the page you last
  looked at. A chip over the tools walks you on: **Question 1 of 2 ›**,
  **3 done · review ›**, then **Next: slides.pdf ›** — and **All caught up**
  when nothing is left.
- An agent's chat shows a bar over the composer while the tab works on a
  markup or asks about one: **✎ paper.pdf · 2 done** opens it, **✎ 3
  markups** shows them.
- On Home, a project whose markups wait on you has a **✎** beside its name,
  and **Needs you** has a **Markups** row.
- In the files library and the 🖼 gallery a file with an open markup shows
  **✎** (**✎!** while it waits on you).

## Project files on the phone

Switch on **Project files on the phone** under **Project access** (off by
default) and a project's screen on the phone opens its files when you swipe
from right to left across it, the screen's right edge included — a drawer
slides in from the right (swipe back, or tap beside it, to close it). A swipe
from left to right goes back, like the ‹ in the header. Inside a tab's Chat
(or a shell tab's Reader) right to left opens the files too (if the agent's
status line is showing, the first such swipe puts it away); left to right goes
back when it starts in the left third of the screen, and further right shows
the agent's status line (a shell tab has none, so there any left→right swipe
goes back); the ☰ in the header opens the files too, in either view. Walk the folders and
open a file —
pictures and text full screen, PDFs in the browser, with Save and Share. Nothing
can be changed, moved or deleted from there. The only writes are adding a new
file with **Upload here** (below), making a **New folder…** (same switch), and
**Remarks** on a PDF (below), each behind a switch of its own.

A project that lives on a remote computer shows a **Which computer's files**
choice, **This computer** (its local copy) or **Remote computer**. The remote
side is read-only and works only while the project is connected on the desktop;
otherwise it says so. The menu on a folder has **Download as zip** (a folder of
up to 2,000 files and 1 GB; files whose names are unsafe to unpack are left
out and counted), and a file can be marked as a favourite, which collects in
the start page's ☆ **Favorites**.

The box under the drawer's head finds a file or folder anywhere in the
project by name: type part of it (several words must all be in the name, in
any case). Each result names its folder; tap a file to open it — the drawer
then stands in that file's folder — or a folder to walk into it. In a git
project, what git ignores (`target/`, `node_modules/`, …) is not searched.

As in the desktop's file tree, the project root's standard files (README,
AGENTS.md, .gitignore, …) fold into a **Project docs** group at the top, with
template badges and ghost rows whose menu offers **Create** for a doc the
project lacks, and what git ignores folds into a **gitignored** row below the
rest of each folder; both start collapsed — tap one to open it.

The **Project docs** group's header reads `present/total`, plus `· n template`
while a doc is still the text Tabtivity wrote; such a doc carries a **template**
pill, and an old `CLAUDE.md` or `GEMINI.md` sits under `AGENTS.md` with a
**pointer** pill. The phone remembers per project whether you opened the group.
**Create** appears only with **Phone may add files to projects** on (see Upload
here below): it writes that one standard doc into the project root from its
template, never over anything, and opens it. It has no Undo — delete the file on
the desktop if you did not want it. A remote project's remote-computer side shows
the group read-only.

- It covers the projects switched on for Mobile, not boxes or the root
  console.
- `.git`, `.tabtivity` and `.env…` are left out, symbolic links are not shown or
  followed, and a folder shows its first 500 entries.
- Files up to 24 MiB open; a longer text file shows its first 24 MiB.
- Switching it off closes the drawer within seconds, without restarting the host.

**HTML pages.** An `.html` file (from the files, the chat or the agent's
outbox) opens drawn as a page, with its scripts off and nothing loaded from
outside; **Source** shows its text. **Open in browser** opens it in the phone
browser's own tab, where its scripts run, walled off from your session. If the
page loads things from the internet (a chart library from a CDN, web fonts,
pictures), a message first lists those addresses: **Allow and open** lets them
load; **Open without internet**, or closing the message, opens the page with
nothing loaded from outside. The button is missing in the iPhone and iPad Home
Screen app, which could not be got back to from a browser tab.

**3D models.** An `.stl`, `.obj`, `.ply`, `.glb` or `.3mf` (from the files, the chat or
the agent's outbox) opens in a 3D viewer: one finger turns it, two fingers pinch
to zoom and pan, and its size and triangle count show at the top. The bar below
has **Fit**; a button that steps through Smooth, Flat and Wireframe; **Up** (Z or
Y); **Cut**, a small sheet with X, Y or Z, a slider across the model, **Flip**
and **Cut off**; and **Measure** (tap two points on the surface for the
distance). A model past 1.5 million triangles, a file past 48 MB (24 MB for an
OBJ, ASCII STL or ASCII PLY), a compressed GLB or a browser without WebGL shows a
message and **Save**. The file is kept for Offline files like any other you open.
**Mark up** (in the head, where a picture has it) freezes the view you are looking at as a
picture and marks it with the picture's tools; **Send to agent** sends the picture with your
marks, the model file and the camera. Once a markup holds a mark its view is locked: opening it
again, also from the Markups list, restores that exact view.

**Remarks.** With **Phone may write remarks into PDFs** on (Settings → Mobile,
off by default, needs **Project files on the phone**), a project PDF opened from
the files offers **Remarks**: highlights and sticky-note remarks are written
into the PDF itself when you press **Save into PDF**, the way the desktop's Remarks do.
They are appended, so the file before stays as it was; a PDF that changed since
you opened it is refused, and you reload it first. The phone shows saved notes
as icons only; their words show on the desktop.

**Black out.** Any PDF in the reader offers **Black out**, with no switch: mark
words or boxes, then **Make copy** makes a new PDF without them, to share, save
or add to the project's folder (`pdf-and-markup`). The PDF itself is unchanged.

### Upload here

Switch on **Phone may add files to projects** under **Project files on the
phone** (off by default, and greyed out while that one is off). The drawer
then shows **Upload here** under the folder trail: tap it, pick one or more
files, and they go into the folder the drawer stands in, one after another,
under their own name. A row per file says **Uploading…**, then **Added to
<folder>** with the name the file got, and the folder's list refreshes.

- An upload never overwrites a file: a name already taken gets `-2`, `-3`, …
  before the extension (`report-2.pdf`). Spaces and symbols become `_`, and a
  name starting with a dot loses the dot. The one thing the same switch lets
  the phone save over is a deck (`.tabdeck.json`) it has opened to edit, and
  only that file: that save is not an upload, is not in the inbox and has no
  Undo (git is the undo).
- Folders whose name starts with a dot (`.github`, `.cargo`, `.vscode`, …)
  and everything inside them take nothing: there the button is missing and
  the drawer's note still says read-only. Elsewhere the note reads
  **Add-only**. An upload never creates a folder; pick an existing one, or make
  it first with **New folder…** (it is add-only too, and can be undone only while
  it is still empty).
- Each file can be up to 24 MiB, and the phone adds at most 1 GB a day to a
  project (an undone upload still counts for that day).
- The file lands untracked: nothing is added to git, committed or synced.
- **Undo** on the landed row deletes the file again while the drawer stays
  in that folder; leave the folder and the row's Undo is gone (the desktop's
  stays). An Undo is refused ("Kept — it was changed or moved since") once the
  file was edited, moved or renamed.
- On the desktop, the status bar's inbox (the tray for what **Send to desktop**
  sent) lists every upload of the last 24 hours under **Added to projects**:
  project · path, size, how long ago and which phone. **Undo** (click twice)
  deletes the file while it is still exactly as the phone sent it; **Keep**
  keeps the file and hides the row on this desktop. A file edited or moved since drops off the
  list.
- Switching the setting off takes the button away at the next folder
  listing; an upload or Undo still on its way is refused ("uploads were
  switched off on the desktop").

### Edit a deck on the phone

A deck (`*.tabdeck.json`, the desktop's slide layers over a base PDF) opened
from the Files drawer is a touch editor instead of its JSON text. It shows only
with **Project files on the phone** on and the desktop's **Deck presenter**
experiment on (Settings → Experimental); otherwise a deck is still the text.

The stage shows the slide's base page with its text, shapes, pictures and icons
drawn over it, and a rail of the slides (under the stage, or in a column on an
iPad held sideways). **Tap** an object to select it, **drag** it to move it,
pull the round **corner** to resize it, **double-tap** a text box (or **Edit
text**) to change its words. **Text** and **Shape** add a box in the middle;
**⋯** on a selection duplicates, deletes, brings forward or sends back;
**Notes** edits the slide's speaker notes; the **⋯** over the rail adds,
duplicates, moves, skips or deletes a slide (a deleted slide's layers are kept
in the deck, as on the desktop). ↶ ↷ undo and redo.

The phone does not reconcile the deck with a recompiled PDF, edit builds, the
theme, fonts or TeX figures, or insert pictures, and it does not rotate
objects; pictures and TeX figures are drawn and can be moved or deleted. Do
those on the desktop, which reconciles the deck on its next load.

It saves by itself (**Saving…**, **Saved**) a moment after the last edit and
when you close it, but only where **Phone may add files to projects** is on:
without it the deck opens read-only and says which switch to turn on. A deck
this version cannot keep whole (written by a newer version, or holding
something it cannot model) is read-only too. If the file changed on the desktop
after the phone opened it, the phone stops saving and offers **Reload**, which
drops its unsaved edits: nothing is merged. Opening and closing a deck without
an edit writes nothing; git is the undo for a save.

### Scan a document

Photograph paper pages and get one PDF, made on the phone. Three places start
it, and each opens the phone's own camera straight away (cancel the camera and
nothing is left on screen):

- **Scan here** in the Files drawer, under **Upload here**, in a folder that
  takes uploads: the PDF lands in that folder as an ordinary upload row, with
  **Undo**. Limit 1 GB.
- **Scan a document** in the project header's **+** menu, just above **Send a
  file**: the PDF goes to the project inbox like any sent file. Limit 24 MB.
- **Scan** in a tab's composer **+** sheet: the PDF is attached like a phone
  file, and its @reference goes with your next message. Limit 24 MB.

The scanner then walks through these steps:

1. **Corners.** The photo opens full-screen with the page outline it found, four
   corner handles and four edge dots. Drag them onto the page; a loupe shows
   what is under your finger, and a focused corner moves with the arrow keys.
   If no page was found, the outline starts inset from the frame with a note.
   An outline that is not a page turns red and dashed and **Next** stays off.
   **Rotate** turns the photo a quarter turn clockwise; **Whole photo** puts
   the corners on the photo's edges.
2. **Clean-up.** **Next** straightens the page. Pick **Auto** (evens the
   lighting and whitens the paper, keeping colour), **Grayscale**, **Black and
   white** or **Original**; the last choice is remembered for the next page and
   for later scans. **Keep page** adds it, **Adjust corners** goes back.
3. **Pages.** Numbered thumbnails: tap one to edit it again, move it earlier or
   later, or delete it. **Add page** opens the camera; **Add from photos**
   takes one photo through the corner step, or several at once, added straight
   away with detected corners and the current filter. A scan holds at most 40
   pages.
4. **Save.** The file name is prefilled (**Scan** and the date and time); the
   page count and the approximate size show above **Save PDF**, which can be
   cancelled while it works. If making the PDF fails, your pages are kept.
   Over the limit, a sentence says to remove pages or save two scans.

Back steps from clean-up to corners to pages; with pages made, leaving asks
**Discard this scan?**.

- Photos never leave the phone: only the finished PDF is sent, through the same
  routes as an upload or a sent file.
- There is no live viewfinder; the phone's camera app takes the photo.
- Page detection assumes the paper is lighter than the surface under it. On a
  white desk, or when it guesses wrong, drag the corners yourself.

## Offline files on the phone

Every PDF, picture and text the phone opens (chat files, the outbox, the
inbox, the Files library, favourites, Mark up) is kept on the phone, up to
24 MB each and 500 MB together, least recently opened dropped first. With
the desktop or server down, the "not reachable" screen offers **Offline
files (n)**; **⚙ This device → Offline files** opens the same list online.

- **What protects them.** Each file is sealed on the phone under your app PIN
  *and* the phone's passkey (the fingerprint, Face ID or screen lock unlock
  the app set up) together: opening the list asks for the passkey and then
  the PIN, every time. A copy of the phone's browser storage alone opens
  nothing — the passkey's part is a secret the phone's authenticator keeps
  (WebAuthn PRF), not the browser.
- **Browsers without passkey PRF keep nothing offline.** Where the passkey
  offers no such secret, or the fingerprint unlock is not set up, This device
  → Offline files reads **Not available in this browser** and no file is
  kept: the PIN alone is too short to protect a copy of the storage.
- **Turning it on.** Where the browser gives the secret at lock set-up,
  keeping starts at once; otherwise open This device → Offline files once
  with your passkey and PIN.
- **What stays in the clear:** how many files there are, their sizes and
  when they were opened, and which (opaquely named) project each belongs to.
  The browser's own cache may still hold pictures you viewed, as it does for
  any web page.
- **When they go:** a project taken off this phone's list takes its kept
  files at the next visit with the desktop reachable; one whose **Project
  files on the phone** switch is off takes those opened from its files.
  Unpairing (when the phone hears of it), a new app lock, **Delete** and
  **Delete all** remove them too. Files kept by an older version under the
  PIN alone were deleted at the first unlock after the update.

## Git on the phone

Tap a project's name on the phone and choose **⎇ Git** to see its git state —
or, on the start page, tap the coloured git mark in a project's row ("not
pushed", "not committed", …). It is read-only — nothing is checked out,
switched or created from there:

- The branch the project folder has checked out (or the commit it is
  detached at), its upstream, and how far it is ahead (↑) or behind (↓) as of
  the last fetch, with the same coloured dot as the project list.
- **Worktrees**, when the repo has more than the project folder: the project
  folder first, then each linked worktree with its branch, whether it has
  uncommitted or unpushed work, and how many of the project's tabs run in it.
- **Branches**: the local ones (● marks the checked-out one; "in …" names the
  worktree that has a branch checked out), and, folded away, the remote
  branches no local branch already tracks.

It works with the desktop closed, refreshes when you come back to the app or
tap **↻ Refresh**, and covers projects only, not boxes or the root console.
The ＋ sheet's **Agents start in** dropdown, under **Runs on**, lists the same
worktrees; it takes one row however many there are, and its list scrolls.

To move a running agent to another of these worktrees, tap the **⎇ branch**
chip in its chat's facts row, as on the desktop (see `agent-clis`). The row
also names the worktree the agent is in. The move needs desktop Tabtivity
open, and is off while the agent works or asks a question.

### What this chat has not committed

In an agent tab's chat, the **Commit** chip next to **Clear** carries a
number when files this conversation edited are still uncommitted — the
number drops as they are committed, from the phone or the desktop. Tap
the chip to see them above the commit choices: each file with "changed",
"new" or "deleted", and the worktree it is in when that is not the project
folder. It works for Claude Code, Codex and OpenCode tabs, with the desktop
closed too. Only the agent's own file edits are counted: a file it changed
through a shell command (a script, `sed`, `git mv`) is not listed, and a
remote project shows no number.

## The Board on the phone

Tap a project's name on the phone and choose **Board** to read what its agent
tabs have said to each other. It is read-only: you write to the tabs from the
desktop. It lists, in one timeline, every direct message, post to all tabs,
note you typed on the desktop and app event (for example two tabs claiming
the same file), with who sent it, who it went to and whether it is still
unread or who has read it. Above the timeline are the files the tabs have
claimed right now.

It reads the project's saved messages, so it works with the desktop closed,
refreshes when you come back to the app or tap **Refresh**, and covers
projects only. Message texts have the same masking as the chat: paths are
shown relative to the project and secrets are hidden. The round counter and
**Stop** stay on the desktop's Board. When tab messages are switched off in
Manage CLIs, the Board says so.

## Local models from the phone

Home → **Local models** opens the Ollama models installed on the desktop
(help topic `local-models`). Each row shows the model's size, its parameters
and quantization, and whether it is in memory: where (**On the GPU**, **N %
on the GPU**, **On the CPU**) and for how long (**Stays loaded until
unloaded**, or **Unloads in N min**). The model new Local Model tabs use is
marked.

- **Load** puts a model into memory and keeps it there; Ollama decides GPU or
  CPU. The desktop's Models & agents menu shows the load while it runs.
- **Unload** frees the memory at once, without asking, and the desktop's
  suggestions and autocomplete leave the model unloaded until it is loaded
  again (help topic `local-models`).
- While a model is in memory, Home's header shows its name in a green pill
  (**+N** when more are loaded), and the Local models row names it too; tap
  the pill to open the list. Both follow a load or unload on the desktop
  within 30 seconds.
- With Ollama stopped, **Start Ollama** starts it — only in ways that need no
  password on the desktop. If it was started as Tabtivity's own server,
  quitting Tabtivity stops it again.
- The list refreshes on its own: every few seconds while something loads or
  starts, otherwise every 10 seconds.
- Downloading, updating and deleting models stay on the desktop; the phone
  offers none of them, and the desktop refuses them.
- Loading a single model when none is in memory makes it the model for every
  role (Tabs included), as it does on the desktop.

The desktop window must be open: with Tabtivity closed, the sheet says to open
the app. A Load that takes longer than the phone waits is not reported as
failed — the list is read again and shows whether it started. If it says to
open the app while Tabtivity is open on the desktop, or says to update
Tabtivity there, the desktop's Tabtivity is older than this feature: update and
restart it. It is on by default; switch it off in Settings → Mobile → **Local
models from the phone** (under **Project access**), and the row disappears.

## Notifications on the phone

On the phone, open **⚙ This device → Notifications** (or **Calendar → Reminders**)
and choose what reaches you, even with Tabtivity Mobile closed:

- **Calendar reminders** — each reminder of the desktop calendar. A tap opens
  the Calendar.
- **Agents** — *When one needs your answer* (an agent tab waiting on a
  question or approval), or *Also when one finishes a turn*. A tap opens that
  tab. A tab you have open on the phone right then does not notify, and one
  tab notifies at most every 30 seconds. Each one starts with the time it
  happened, on your phone's clock.
- **What a notification shows** — *Names and details* (event title, time and
  place; project and tab), or *Only that something wants you*, for a lock
  screen others can see; an agent notification still shows its time.

Tabtivity must be running on the desktop: it is what notices the reminder or the
agent's turn.

- This is the one Mobile feature that leaves your tailnet: notifications travel
  through your phone browser's push service (Google, Apple, Mozilla or
  Microsoft). Each one is encrypted to your phone first, so the service cannot
  read it.
- On iPhone, add Tabtivity Mobile to the Home Screen and open it from there;
  Safari tabs cannot receive notifications.
- A calendar whose alerts are switched off on the desktop stays silent on the
  phone too. Revoking a phone stops its notifications at once.
- Only agent tabs of projects (and boxes) the phone may reach notify.

## If the phone won't connect

"Connecting to your workspace…" that never finishes, or a splash saying the
desktop can't be reached or didn't answer, usually means the phone's own
Tailscale is not carrying traffic. The splash lists these steps itself, in the
phone's language:

1. Open the Tailscale app on the phone (on Android the splash has an **Open
   Tailscale** link) and check it is connected.
2. If it already says connected, **force-stop** it — Android: Settings → Apps
   → Tailscale → Force stop — and open it again. After the phone changes
   networks Tailscale can stay "connected" while passing nothing, and its own
   off/on switch does not clear that; a force stop (or restarting the phone)
   does.
3. Still nothing: turn airplane mode on for a few seconds, then off, and
   press Retry.
4. Only one VPN runs at a time on a phone: another VPN app switched on
   silently takes Tailscale's place.
5. Still stuck: check the desktop is awake and Tabtivity is running on it.

To make it rarer on Android, set Tailscale's battery use to **Unrestricted**
and turn on **Always-on VPN** for it (search Settings for "VPN", then tap the
gear next to Tailscale; Samsung lists it under Connections → More connection
settings → VPN).

Under the steps, **Technical details** unfolds the connection log (each
attempt's warm-up and sign-in requests with their timings). It is there for a
bug report; you don't need it to get connected.

The splash also shows the phone app's version and bundle id (`v0.1.x ·
<8 characters>`), the same line as the home screen's header. The id changes
whenever the phone app's code does, and only then. After the desktop updates,
an id that did not change means the phone may still be running an old copy:
close and reopen the app.

The desktop keeps the phone's server up to date by itself: each time Tabtivity
starts, a server older than Tabtivity is replaced (phones reconnect within
seconds). If that fails — Tailscale down, say — the old server keeps running
and **Update** in the status bar's Mobile menu (or **Settings → Mobile → Update
mobile host**) does it by hand; either appears only while the server is behind.
**Reconnect** in that menu restarts the server if it stopped.

## The desktop app in a browser on this computer

**Settings → Mobile → Advanced options → Serve Tabtivity to a browser on this computer** has the
Mobile host also serve the whole desktop app at `http://127.0.0.1:<port>/desktop/` — for a browser on
this computer only, never through Tailscale. Open **Show sign-in link** once
in the browser. The link carries this computer's sign-in token, which is the
whole protection: anyone with it can use the app as you, so keep it off on a
computer other people use. A project's container or VM, and a remote
project's background sync, are shared sensibly between the window and the
browser: a container stays up while either uses it, and a VM opened in one
is refused in the other until it is shut down there.

## Linking several computers

**Settings → Mobile → Advanced options → Linked desktops** prepares one
installed phone app to show more than one computer. A link lets another
computer's phone pages appear inside this computer's phone app, and the other
way round. It shows this computer's own address with **Copy address**; to link,
type the other computer's phone address (`https://<machine>.<same
tailnet>.ts.net`, with a port if it serves on one) and press **Link**, and add
this computer's address in the other computer's Settings → Mobile too — each
must list the other. It is refused, with the reason, for an address that is not
one exact `https://` address without a path, another tailnet (or a `*.c.ts.net`
name), this computer itself, one already linked, or a ninth. It needs this
computer's Tailscale Serve address saved as the **Verified Serve origin**
(under Set up Tailscale Serve), and applies at once.

A link is only permission to be shown inside each other: the phone still pairs
with and signs in to each computer on its own, and each keeps its own lock,
settings and access (a project's phone list is never shared). In the phone app,
the switch button in the header (also on the lock, pairing and setup screens)
lists the linked computers; picking one shows that computer's phone pages inside
the app, where you pair with and unlock it as usual. The app remembers the
computer you picked. Notifications from a computer shown this way need that
computer opened in the browser on its own.

To keep one computer from tricking you into tapping something on another, a
computer shown inside the app takes taps and keys only while the phone's
browser confirms nothing covers it. Chrome on Android can confirm that, so
there it just works; while the switch list is open over it, it waits until the
list closes. iPhone and iPad (Safari) and Firefox can't, so there it shows a
card instead, with **Open … on its own** (the computer in its own browser tab)
and **Choose a desktop**. A phone that has the app open takes
up a change at the app's next update.

## One phone at a time

Under **Settings → Mobile → Paired devices** each phone has its own controls
(the Mobile host must be running):

- **To-do / Calendar / Mail** — press one off to keep that phone out of the
  section. Its tab disappears from the phone, the computer refuses the
  section's requests from that phone, its alert rows leave the phone's Home
  strip, and a phone without Calendar gets no reminder notifications. The
  other phones are not affected.
- **Projects on this phone** — the projects and boxes that phone can open.
  **Disconnect** takes the phone off one. A project open to *all phones*
  then stays open to the other phones paired now (a phone paired later is
  not added); disconnecting the last phone turns the project's Mobile access
  off. **Add project** opens one more for that phone; a project that was off
  opens for that phone alone.

A phone that is paired again counts as a new phone and starts with every
section shown.

## If a phone goes missing

The status bar's Mobile button shows the host status. **Revoke** drops one device;
**Lock down** forgets every paired device and stops the host. Both also cancel
the prompts that phone was holding for an agent, the schedules it made or
last edited, and the collected prompts it wrote once they are sent, so
nothing it left behind is typed later; so does taking a project or box away
from a phone. Also remove the device from your Tailscale machines.

A phone paired again counts as a new phone: projects limited to **Only these
phones** do not include it until you tick it again. After **Lock down** (or
**Forget all devices**) every such project reaches no phone and shows
**No phones ▾** in Mobile settings until you pick its phones again; projects
set to **All phones** reach the newly paired phones as before.
