# Features

The full feature tour, moved out of the [README](../../README.md). For setup and troubleshooting of single features, see the user help in [docs/help/](../help/).

Inside a project, Tabtivity is an operational cockpit — a root control terminal for
the workspace, agent terminals scoped to the project (Claude, Codex, Gemini, or
a local Ollama model), a tiling tab layout, a hover-revealed file panel with
built-in viewers, and cross-project app controls that follow you between
projects. Around that core it has grown the surfaces you'd otherwise leave the
window for: mail, a calendar with a to-do board, a reader-mode browser, a print
manager, an Agent Skills library, TeX workspaces, a slide presenter, and a
private daily recap — each of them a list and a handful of verbs Tabtivity can
render itself.

## Project desktop (the first differentiator)

- **Workspace management**: X11 two-desktop parking model, KDE Wayland
  per-project virtual desktop model, and a Windows `SW_HIDE`/`SW_SHOW` parking
  model (with best-effort virtual-desktop pinning). macOS parks applications
  through hide/unhide. Global app windows stay visible across project switches.
- **External window tracking**: file opens use `xdg-open` (Linux), the shell
  open verb (Windows), or LaunchServices (macOS). Launched apps are tracked and
  shown in the side panel; macOS tracking and parking operate per application.
- **Default app mapping**: file extensions use per-project overrides, global
  defaults, system MIME defaults, or a manual "Open With" picker.
- **Time tracking**: Tabtivity records active project sessions and shows today's
  elapsed time on project pills.

## Remote machines & HPC clusters (the second differentiator)

Tabtivity treats remote hosts as first-class: it **manages a fleet of machines** and
**runs your projects on them**, from a single SSH box to a full HPC cluster —
with the same file tree, viewers, Git panel, and agent tabs you use locally, and
without an sshfs/FUSE mount anywhere.

- **Machine hub**: register SSH hosts once (independent of any project) in the
  header's machines indicator — see a live CPU/GPU usage bar per machine,
  connect/disconnect, arm silent auto-connect on launch, and drag a machine onto
  a project to attach it as a compute host. The Machines view merges project
  hosts and global machines into one list sorted by state; each row opens a
  shell on its machine. When connecting a host you can choose the folder its
  agent CLIs live under, to keep them out of a small-quota home.
- **Servers on a host**: a server a remote tab prints (JupyterLab with its
  token, TensorBoard, Vite, any `http://localhost:PORT`) gets a chip; **Open**
  forwards the port to this computer and opens it in your browser.
- **Point a project at a host**: enter an SSH address (`user@host[:port]`),
  connect, and browse the remote filesystem in-app to pick the project root —
  no mount involved: the file tree and file I/O go over SFTP, terminal and
  agent tabs run **on the remote host** over `ssh -tt` (multiplexed over a
  ControlMaster socket), and git runs on the host, with the agent CLI
  auto-detected/bootstrapped there and authenticated with the remote's own
  login. Auth uses your existing SSH setup (keys / agent / `~/.ssh/config`) or
  a password you can optionally save to the OS keychain.
- **Run on the remote host**: a project can point at a host — at creation, or by
  *extending* an existing local project onto one in place — and run its agent,
  shell, and Python tabs *on that host* over `ssh -tt`, with the file tree, Git,
  and in-app viewers all reading the remote tree over SFTP. Everything rides one
  pooled ControlMaster connection per machine, and VPN-gated hosts bring up an
  OpenVPN tunnel first (a per-config **Keep connected** switch stops OpenVPN
  from ending an idle tunnel). Extending can also drop the local copy after a
  preview, leaving the project remote-only.
- **A local copy that stays in step, on purpose**: the project keeps a local
  mirror kept current by two transports that split the tree by Git. **Git
  lockstep** moves *tracked* files semantically — commits and refs via
  `git bundle`, never `.git` bytes — while an opt-in, per-folder **byte-sync**
  moves everything else. So your editor, agents, and Git history see the project
  locally, while gigabytes of host-side experiment output stay on the host until
  you ask for them; a setup census offers to exclude the giant folders
  (`node_modules/`, `.venv/`, `data/`, `checkpoints/`) up front. Byte-sync moves
  four files at once, and an opt-in per-project switch lets auto-sync settle a
  file both sides changed by its newer copy, backing up the loser first. The
  resolver shows each side's modified time and which is newer, and **Hand to
  an agent** gives an agent both copies plus a `CONFLICTS.md` to merge.
- **Many machines per project**: beyond the primary host, add extra *worker*
  machines — their code is kept in sync from the project (one-way, tracked files
  only) and their experiment outputs are pulled back on demand. A worker on a
  **shared filesystem** (e.g. an HPC compute node on a shared home) is used in
  place, with nothing copied and no Git run on it.
- **Persistent sessions**: a long run lives in a tmux session per shell tab, so
  a job survives an SSH drop, a laptop sleep, a VPN drop, or Tabtivity quitting, and
  the tab reattaches on relaunch. A **Sessions view** lists every running session
  across all connected machines, with per-row attach/rename/kill.
- **Remote system monitor**: a host's CPU, memory, and GPUs (AMD + NVIDIA,
  including per-process GPU memory) are sampled over the same SSH connection and
  shown alongside the local machine's.
- **HPC / SLURM** *(built, but untested pending real-cluster QA)*: submit a batch
  script with `sbatch`, watch its live log, list and cancel your queued jobs, and
  open an interactive compute-node shell via `srun` — without memorizing the
  commands. A guided **HPC pipeline wizard** walks a cluster newcomer through
  login → project → data upload → job → watch.
- **HPC workspaces** *(same QA caveat)*: on clusters that hand out scratch space
  on the parallel filesystem via `hpc-workspace`, Tabtivity allocates, lists,
  extends, and releases workspaces from the app, and can put the project's remote
  root *in* one — so the data lands off the quota'd `$HOME` before the first byte
  is uploaded. Nothing is site-specific: the host is asked which filesystems and
  limits it offers.

## Every agent from your phone (the third differentiator)

**Tabtivity Mobile** is an **opt-in** companion web app for a phone or an
**iPad** that reaches this desktop's *agent and shell tabs* — read what an
agent is doing and answer it from another room. On an iPad held sideways the
cards stand two to a line, and the Apple Pencil marks up PDFs (below). It is a compact terminal-control product, not a mobile copy
of the workspace, and it is the same product for every agent CLI: the vendor
does not have to ship a phone app for the agent you are running.

- **Every agent, whether or not its vendor has a phone app.** Any agent tab
  with a resumable session is reachable — Claude, Codex, Gemini, Qwen,
  OpenCode, Copilot, Cursor, Grok, Antigravity, Vibe, or a custom command with
  its own resume arguments — because the phone attaches to the tab's tmux
  session on your desktop rather than to a vendor API. Claude's own
  remote-control feature stays what it is (Claude-only, through Anthropic's
  relay) and is independent of this.
- An **Agents** mode lists every session that is working, waiting on a
  decision, or done, flat across all opted-in projects and waiting-first — the
  one question a phone is picked up to ask. Tapping a row lands in that
  session.
- A loopback-only sidecar on the desktop, published to your own **Tailscale
  tailnet** with `tailscale serve`; there is no public endpoint and no Tabtivity
  server in the middle. Devices are paired and authenticated explicitly, and the
  desktop mediates every tab creation.
- Raw project ids, paths, commands, and tmux targets never cross the browser
  API — the sidecar core (`services::mobile_control`) is `AppHandle`-free and
  path-free by construction.
- **Chat** presents a session as a conversation. For the CLIs with a Chat
  view (Claude, Codex, OpenCode, Copilot, Antigravity, Muse, Cursor) it reads
  stored prompts and answers, with explicit truncation limits; when that record
  is unavailable it falls back to the terminal screen. A strip over the chat
  lists the conversation's **Files**, **Links** and **Shell commands** (masked),
  and every code block has a Copy button; hold a file card to Save, Share or
  Delete it. `/resume` opens a sheet of the folder's earlier chats. Model and
  effort selection, scheduled prompts, closing and archiving tabs, and the
  `tabtivity-send` file outbox are also available from the phone.
- **Start page**: a Waiting · Working · Done bar opens the Agents list, **Needs
  you** gathers questions and alerts, and projects show as a list, a grid or by
  box, with ☆ Favorites. A status line names the connection, a local model in
  memory and the desktop's VPN, which the phone can bring up.
- **Voice**: dictation edits the draft by voice ("Tabby scratch that",
  "Tabby replace …"), "go Tabby" sends, and "Tabby navigate" moves between
  projects and tabs. **Hands-free** in the chat menu sends after a pause, can
  read the answer aloud and listens again.
- **Offline files**: PDFs, pictures and texts opened on the phone are kept
  sealed under the phone's PIN (up to 24 MB each, 500 MB in all), so they open
  without a connection.
- **Per phone**: Settings → Mobile decides per phone whether it may open shell
  tabs and the root console (off for every phone until you tick it), and a
  paired phone can be renamed. **Linked desktops** lets one phone switch
  between several computers.
- **iPad and keyboard**: a landscape iPad puts a tabs rail and a session
  overview beside the chat; with a hardware keyboard, Shift+Space steers the
  app like the desktop.
- **Files from the agent to the phone**: a picture the agent wants you to see —
  a screenshot it took, a plot it rendered — it runs `tabtivity-send <file>`, and
  it lands on the screen you last typed into that tab from: the phone shows it,
  or on the desktop the agent names the file and the Chat draws it. Before you
  have typed into the tab it goes to both; `--phone` or `--desktop` picks one
  when you name it ("send it to my phone"). Local and container tabs can send any file up to 24 MiB:
  images open full screen, text opens a preview, PDFs open a browser tab, and
  other files download. Every tile offers Save and Delete, and the project
  screen reaches the whole gallery from its header as well as from the shelf
  under its tab cards. Share is available where the phone browser supports
  file sharing; stdin works with `command | tabtivity-send -n tests.log`.
  Sent files are deleted after 30 days, and files you send from the phone into
  a project after 90; save anything you want to keep.
- **Project files, read-only** (opt-in, off by default): a left→right swipe on
  the phone's project screen, or from the left third of a tab's Focus view,
  opens a drawer that walks the project's folders
  and opens files in the same viewer; a full-screen library searches them,
  groups files by kind and downloads a folder as a zip. Folders and files travel as sealed
  tokens, never paths; `.git`, `.tabtivity`, `.env…` and symlinks are left out,
  and nothing can be changed — **Upload here** and **New folder…** each sit
  behind a switch of their own. The library's root carries the desktop's
  **Project docs** group (template and pointer badges); with uploads on, a
  missing standard doc's ghost row can **Create** it from its template.
- **PDF markup for the agent** *(new, live QA pending)*: open a PDF the agent
  built — a paper, a slide deck, a plot — and mark it up with a finger, a
  stylus or the Apple Pencil (a pen starts marking on its own, fingers still
  scroll). **Submit** hands the marks to the agent, which makes the changes,
  rebuilds and sends the PDF back, with **Undo** for the round. The agent can
  ask you about a mark right beside the page, and tick off the ones it has
  handled. The desktop PDF viewer has the same **Mark up**. **Black out** on
  the phone makes a redacted copy and leaves the original untouched.
- The phone gets a touch terminal (readable-screen mode, touch scrolling, a
  composer, voice input), a to-do board, Alerts with Done actions, opt-in mail
  flag/reply actions, last-tab restore, an offline app shell, and a local lock.
  Project boxes are selectable scopes too. Access is granted **per project**,
  for every project type; tabs inside a container or VM don't reach the phone
  yet.
- A desktop header control shows host status; Settings carries the opt-in, the
  security-health readout, and one-click terminal setup.

**Set it up.** Until Mobile is set up, clicking the Mobile indicator in the
header opens a guide with these steps. The full version, with troubleshooting,
is in [docs/help/mobile.md](../help/mobile.md).

1. Install Tailscale on this computer and sign in.
2. Install the Tailscale app on the phone and sign in to the same tailnet.
3. Publish Tabtivity privately with Tailscale Serve (8742 is the default port):
   `tailscale serve --bg http://127.0.0.1:8742`. The guide's **Set up in
   terminal** button runs it for you. Use Serve, never Funnel.
4. Open **Settings → Remote & mobile → Mobile**, press **Detect Tailscale Serve
   settings**, check what it fills in, then switch Mobile on.
5. Under **Project access**, switch on the projects and boxes the phone may
   reach. All start off.
6. Press **Show install QR** and scan the `https://…ts.net` address with the
   phone (Tailscale must be connected there).
7. Press **New pairing code** and type the code on the phone within five
   minutes. Never send it by chat, e-mail or screenshot.
8. Optional: add the page to the Home Screen (iPhone and iPad: Share → Add to
   Home Screen; Android: browser menu → Install app). On iPhone and iPad this
   is needed for notifications.

*Host setup is implemented for Linux (systemd user service), macOS (launchd),
and Windows (Run key). Cross-platform and full real-phone security/acceptance QA
remain; some Mobile UI has been live-tested.*

## Agents and terminals

- **Agent-terminal orchestration**: create Claude, Codex, Gemini, Muse Code,
  and the other built-in agent CLIs, or plain shell
  tabs from the tab bar; create local Ollama-backed Vibe tabs from installed
  models; rename, close, and reorder them by drag and drop. The `+` menu's
  Agents group is searchable, its quick picks are configurable, and you can
  register your own agent CLI through "＋ Add agent…". Tab layout is persisted
  per project. Settings shows installed CLI versions against the versions
  Tabtivity was checked with, and **Check all for updates** / **Update all**
  in Manage CLIs look up each installed CLI's newest release and re-run its
  installer on request. A tab's right-click menu can **Mark as unread** an
  agent tab you have read, to come back to it later. On a remote project the
  `+` menu offers each CLI only on the hosts that have it and installs a
  missing one in a visible terminal.
- **Agent Chat**: an agent tab of a supported CLI shows its conversation as a
  **Chat**, beside **Data** (the files, links and shell commands it names),
  **Diffs** (what it changed) and **Terminal**. The message box stays docked
  under every view, and a switch keeps the Chat in the side panel beside them.
  Its status line shows and changes the model and reasoning effort and shows
  the context left, the 5-hour and weekly limits and a "Cache cold" mark on an
  idle conversation. Questions and permission requests are cards you answer
  with a click; a queued prompt offers **Send now**; subagents at work show as
  pills (message a Claude subagent, stop an OpenCode one); `+` in a Diffs
  gutter adds a note for the agent; `/resume` reopens an earlier conversation
  of the folder. Math is typeset, code blocks have Copy, and a web link shows
  its exact address and asks before it opens.
- **Voice in the Chat**: dictate into the message box, edit the draft by voice,
  say "go Tabby" to send and "Tabby navigate" to move between projects and
  tabs; **Hands-free** *(experimental)* sends after a pause. Settings → Voice
  installs natural read-aloud voices and picks the languages dictation listens
  for.
- **Continue in a new session**: a local agent tab's right-click menu opens a
  fresh tab, in the same CLI or another, that picks the work up from a
  `HANDOFF.md` — optionally with the old agent's own summary while its prompt
  cache is warm. The → beside any message in the desktop Chat does it from that
  message. A usage-limit notice offers the same, never switching on its own.
- **Tab archive and tab search**: right-click → **Archive** puts a tab away;
  `+` → **Archived tabs…** or the side panel's Archive view reopens it (an agent
  resumes its conversation, a viewer its file). `Ctrl+Shift+A` searches the
  tabs of every project.
- **Stop idle agent tabs**: under Settings → Power & performance, agent tabs
  beyond a count, unused for a while, or while free memory is low lose their
  process but keep their tab, and resume their conversation when shown or
  when a scheduled prompt is due.
- **Per-turn checkpoints** *(experimental, off by default, live QA pending)*:
  a local agent tab's folder is saved into a store of Tabtivity's own as each
  turn starts and ends (Claude and Codex, which report turns through hooks); the
  Chat's **Restore files to before this** puts the files back, with an undo, and
  the Diffs view can compare against any checkpoint.
- **Agents view and prompt chart** *(implemented, live QA pending)*: inspect
  each tab's activity, latest prompt, and model from the side panel; open a
  project-scoped chart tab with a zoomable timeline of sent, queued, and
  scheduled prompts. Collect Markdown drafts on a strip or free-position board,
  tag/filter them, select several cards, and link related prompts or ordered
  follow-ups. An inspector edits the selected card; a chain of follow-ups is a
  **sequence** you can pause, skip or stop; a usage band shows each agent's
  5-hour window so a card can land after a reset. The Chat's **Schedule**
  button opens the same scheduling for its tab. Prompt history records the
  answering model when available.
- **Scheduled prompts and chains**: one-time, daily, or selected-weekday rules
  deliver to an idle agent while the desktop app is open. The chart allows one
  independent rule per tab; further prompts can follow through an **after**
  link. Follow-ups wait for the source turn to finish and then stay idle for
  five minutes. Claude/Codex hooks provide turn state when available; other
  agents use a best-effort output/idle fallback. Due schedules have a one-hour
  catch-up window and record missed deliveries. Delivery replaces any unsent
  terminal composer draft, including in a focused tab. When a CLI has hit its
  usage limit, a new schedule defaults to just after the reset, and the Agents
  view's **Continue** switch sends "continue" once the limit lifts.
- **Tiling subwindows**: the center panel is a tiling layout — drag a tab onto
  another subwindow's left/right/top/bottom edge to split that direction into a
  new pane, or onto its center to move the tab in. Splits resize with draggable
  dividers, each subwindow keeps its own tab bar, and the whole tree is persisted
  per project. A subwindow's tab bar also offers a **pop-out** button that
  detaches that group into its own borderless OS window; the detached window is
  tracked as a project-owned window and parks/restores with its project on switch.
  Dock it back with the ⤓ button (re-docks into the main layout; session-only, so
  it re-docks on restart too). Closing the popped-out window instead closes its
  tabs for good — they are not docked back and do not restore on next launch.
- **Tabby, the chat assistant** *(on by default; its own Settings page turns it
  off)*: a chat in the Cockpit window, opened from anywhere with `Ctrl+Shift+Y`,
  that can search and read the web and look things up in Tabtivity's help, with
  no access to your folders, projects, mail or calendar. See
  [docs/help/assistant.md](../help/assistant.md).
- **Local models only** *(per project, live QA pending)*: a pill-menu switch
  that lets a project start agents on a local model alone, with no cloud agent
  or sign-in; on Linux, **Cut network** also takes the local agent's network
  away except a checked relay to the local Ollama. See
  [docs/help/local-models.md](../help/local-models.md).
- **Root console**: `Ctrl+Shift+R` or ✦ opens one console window whose view
  strip holds Now, Projects and Tonight (what your agents are doing and did
  while you were away), Mail, Calendar, To-do, Agents, Models, Machines, and
  Root — tabs in `~/tabtivity/root/` with workspace-level context files.
- **Project terminals**: each active project gets a PTY tab scoped to its
  directory, with best-effort project-local XDG sandbox paths.
- **Ollama model management**: the Settings Ollama panel shows installed
  models, running CPU/GPU state, parameter and quantization details, plus
  catalog install, update, unload, and delete controls. The registry browser
  can also list Hugging Face GGUF repos, and the panel sets the server's
  context window, keep-alive and prompt-cache precision.
- **Other local runtimes**: the Models view adds a tab per llama.cpp server,
  LM Studio, Lemonade, oMLX (Mac) or other OpenAI-compatible server beside Ollama; **Open
  with …** starts a coding agent on one of its models, and **Test speed**
  measures a model's tokens per second (the `+` menu shows the tested rate).
- **Suggestions from a local model**: with a model on the **Suggestions** role
  chip, Codex, OpenCode and Copilot tabs (and Claude tabs without a suggestion
  of their own) get a dimmed guess at the next prompt after each turn, and a
  prompt being typed gets its continuation; Tab or → takes it, nothing sends
  it.

### Agent CLIs, resume, and tools

Tabtivity launches agents in xterm.js PTY tabs. The table below describes the
current integration state.

| Agent | Resume behavior | Live verification |
| --- | --- | --- |
| **Claude** (`claude`) | Per-tab conversation via session hooks; preserves the CLI-selected permission mode on resume. | Core tab use confirmed; newer resume/activity paths still have open checks. |
| **Codex** (`codex`) | Per-tab conversation via hooks or hook-free binding, including the SQLite session index. | Core tab use confirmed; newer binding/activity paths still have open checks. |
| **Gemini** (`gemini`) | Continues the latest conversation in the directory. | Core tab use confirmed; restore remains less precise than Claude/Codex. |
| **Vibe** (`vibe`) | Per-tab session by the id its post-agent hook records; a tab with no record yet, or on a remote host, continues the latest saved session. | Pending. |
| **Ollama via Vibe** | Isolated per-model `VIBE_HOME`; continue-latest where a resumable tab is available. | Partial. |
| **OpenCode, Copilot** | Per-tab session: OpenCode by the id its plugin records at each prompt, Copilot by a session id the tab pins at launch. Remote tabs continue the latest. | Pending. |
| **Antigravity** (`agy`) | Per-tab conversation (1.5.2 and later): a hook records each tab's conversation and the tab resumes it with `--conversation <id>`. A tab that never took a prompt starts fresh; tabs from before the hook, and remote tabs, continue the latest. | Pending (probed offline on 1.5.2–1.5.9). |
| **Muse Code** (`muse`) | Per-tab session (1.3.0 and later, Linux and macOS): a prompt hook records each tab's session and the tab resumes it with `resume <id>`. Otherwise `resume --last`, skipped where the folder has no prompted session. | Pending (probed offline on 1.3.0 and 1.4.15). |
| **Qwen, Cursor, Grok, Droid** | CLI-specific continue-latest flags. | Pending. |
| **Kiro, Cline, Aider, OpenClaw, Goose, Pi, Plandex, SWE-agent, Mini SWE-agent, Crush, Amp, Kimi, Qoder, Auggie, Kilo Code, Continue.dev, Junie, CodeBuddy** | Launch support; no built-in tab restore path. | Pending. |
| **Custom agents** | Optional resume arguments supplied by the user. | Depends on the command. |
| **Shell** | Respawns an ordinary shell or reattaches its tmux session where configured. | Core tab use confirmed. |

#### What each CLI supports beyond a terminal

Every built-in CLI runs in a terminal tab. These ones also support more:

| CLI | Kept up to date | Comes back after a restart | Chat view (desktop) | Chat on the phone | Earlier chats (Resume menu) | Diffs |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Claude | ✓ | ✓ same chat | ✓ | ✓ | ✓ | ✓ |
| Codex | ✓ | ✓ same chat | ✓ | ✓ | ✓ | ✓ |
| Copilot | ✓ | ✓ same chat | ✓ | | ✓ | ✓ |
| OpenCode | ✓ | ✓ same chat | ✓ | ✓ | ✓ | ✓ |
| Antigravity | ✓ | ✓ same chat | ✓ | ✓ | ✓ | |
| Meta Muse Code | ✓ | ✓ same chat | ✓ | ✓ | ✓ | |
| Mistral Vibe | ✓ | ✓ same chat | | | | |
| Gemini | | ✓ newest chat in the folder | | ✓ | | |
| Qwen, Cursor, Grok, Droid | | ✓ newest chat in the folder | | | | |

- **Kept up to date**: these seven CLIs are checked against each new release.
  The other built-in CLIs still install and run, but support for their newest
  version may lag behind.
- **Same chat**: each tab returns to its own conversation. OpenCode, Vibe,
  Antigravity and Muse learn which chat is the tab's from its first prompt;
  before that (and always on a remote host, and for Muse on Windows) they
  behave like *newest chat in the folder*.
- **Newest chat in the folder**: the tab continues the most recent chat in
  its folder, so two tabs of the same CLI in one folder both return to that
  one chat. Picking a chat in the Resume menu fixes the tab to it.
- Antigravity's and Muse's per-tab resume and Muse's chat view are new and
  not yet tried in a real window. All other built-in CLIs start fresh after a
  restart; a custom agent can bring its own resume option.

The default agent command is set in Settings, and each new tab can select a
built-in or custom CLI. The agent fence and project runtime tier determine
filesystem access; project-local XDG paths alone are not an isolation boundary.

**Session resume.** Claude and Codex track each tab's own conversation across
restarts. Tabtivity installs session hooks keyed by `TABTIVITY_TAB_UID`, so a
`/clear` can update the recorded live session. Codex also has hook-free binding,
including its SQLite-backed session index; its hooks may need one-time `/hooks`
trust. OpenCode (a plugin), Vibe (a post-agent hook) and Copilot (a pinned
session id) also come back to each tab's own session, as do Antigravity and Muse,
each through a hook that records the tab's conversation at a prompt (Muse not on
Windows). Qwen, Cursor, Grok, and Gemini have continue-latest restore paths.
Those cannot distinguish several conversations in the same directory. Custom agents can supply
resume arguments; agents without a supported resume path are not restored.

**Permission and activity.** Set permission mode inside the agent CLI. On Claude
resume, Tabtivity reapplies the mode its hook recorded to preserve that choice.
Turn hooks also drive the working, decision-needed, and finished states for
Claude, Codex, Vibe, Copilot, OpenCode, Antigravity, and Muse (Antigravity and
Muse without the decision state); agents without a hook verdict use
terminal-output heuristics.

**Tabtivity's tools (MCP).** Agents opened in the root console get Tabtivity's
own tools: calendar, to-do board, project sweeps, and the
"open this overlay" verbs (see [Workspace apps](#workspace-apps)). Claude gets
an inline `--mcp-config`, Codex a `-c mcp_servers.tabtivity.*` override, and every
other CLI the `TABTIVITY_ROOT_MCP_URL`/`TABTIVITY_ROOT_MCP_TOKEN` environment — on
the command line, never in the CLI's own config files. Reads are annotated
read-only and writes destructive, so a CLI that asks before tools asks for the
right ones; approval itself stays the CLI's own. Settings has the single
switch, on by default.

**Lanes for project agent tabs.** Every local project agent tab also gets small
per-tab tool lanes (cockpit notes, git push and CI, help, PDF markup, print,
scheduled prompts, and messages to the project's other agent tabs). Claude,
Codex, Copilot and OpenCode are given them at launch; every other CLI finds them
through the `tabtivity-mcp` command, which a start-of-session hint announces. The
tab messaging lane lets the agent tabs of one local project leave each other
short plain-text notes. They reach the recipient only as a tool result marked as
written by another agent tab, never as your prompt, and the cockpit's Messages
fold shows you every one *(implemented, live QA pending)*. The cockpit lane
shows what an agent reports about itself — activity, progress, handoff,
blocker, milestones — in the Now view, and the print lane's requests wait for
your **Approve & print** in the print preview. The pill menu's **Tabtivity
tools…** dialog switches each lane off for one project.

**Custom agents.** Any other agent CLI can be registered from "＋ Add agent…" in
the tab menu and then appears in the Agents group like the built-ins. Manage
CLIs also keeps custom OpenAI-compatible endpoints (base URL, key, monthly
limit) that OpenCode tabs can run on.

Local Ollama models are available from the tab `+` menu when Ollama is
installed and reachable. Tabtivity can start the Ollama service, list installed
models, and create a `vibe` tab for a selected model. The per-model `VIBE_HOME`
config pins `active_model`, registers the Ollama provider, and disables Vibe
tool calls for local models so local tabs do not mutate global `~/.vibe`
configuration.
For tool-capable models, the local-agent picker also supports Claude Code,
Codex, OpenCode, Droid, and OpenClaw through the installed Ollama/CLI integration,
with availability and model capability checks.

## Projects and boxes

- **Project creation and import**: the `+` button creates a new git-backed
  project or imports an existing directory (keep in place, copy, or move).
- **Project switcher**: the header's scope picker selects projects, boxes, and
  Root. Project pills show activity and pending decisions; hover to inspect
  the path, Git state, today's active time, and live CPU%.
- **Project boxes (meta-project grouping)**: temporarily join two or more
  projects into a *box* — its own pill in the switcher — for side-by-side file
  work, cross-project copy-paste, PDF merges across members, and box-rooted
  agent tabs. Membership is non-exclusive (a project can sit in several boxes);
  member pills keep rendering individually with a small ▣ badge. Add via the
  pill menu's Boxes group, Ctrl-click multi-select → "Box these…", the box
  editor, or by dropping a pill on a box; a box only ever disappears through
  the editor's explicit, confirmed Dissolve. Opening a box lands in a per-box
  folder under `~/tabtivity/boxes/<name>/`, which carries managed
  `CLAUDE.md`/`GEMINI.md`/`AGENTS.md` link blocks plus one symlink per member
  (Unix), so agent CLIs can traverse into every member's tree; hover the pill
  to list members and click one to jump to it. Box membership lives in a
  sibling `boxes.json`, so `projects.json` is untouched. Box tab scopes
  persist and restore like a project's; box tabs run locally, with local agents
  covered by the agent fence and access derived from the box's member roots.
- **Export, import and archive**: **Export project…** writes one
  `.tabtivityproj` file (files, optional git history and open tabs) for another
  computer, and **Export Projects…** packs several into one file whose import
  lets you tick which to bring in; closed projects can be archived and
  restored, and projects archived more than 30 days ago are offered for
  deletion in a popup that asks first. A local project's folder can be renamed
  from the pill's rename dialog or moved elsewhere on disk with **Move
  project…**; tabs and agent conversations come along. See
  [docs/help/project-transfer.md](../help/project-transfer.md).
- **A tidy pill row**: right-click a pill → View → **Hide from All projects**
  takes it off the row without closing it, and the logo menu lists what is
  hidden. Hover a status dot under a pill for that agent tab's own card.
- **Publish to GitHub / GitLab**: a local (or SSH-remote) git project can be
  published to a new GitHub or GitLab repository from the project pill menu.
  Choose the provider and public/private; Tabtivity runs `gh repo create …
  --source=. --push` (GitHub) or `glab repo create … --remoteName origin`
  followed by `git push` (GitLab) via the system CLI (over `ssh` on the host
  where the bytes live for remote projects), then records the new push target
  (`git_type` becomes `remote-public`/`remote-private`) and provider. Requires
  the chosen provider's CLI — `gh` or `glab` — installed, with authentication
  from the CLI or a saved token under Settings → Git hosting.

## Isolation tiers: container and VM

A project's tabs run in one of four trust tiers, and the tier is a property of
the project rather than a different way of working.

- **Local** — shells and agents run on the host, in the project directory.
- **Containerized** *(local projects, Docker; Docker Desktop on Windows/macOS)*: flip the pill's "run this
  project in a container" toggle and every shell and agent tab `docker exec`s
  into **one** session-lived, capability-dropped container. The project folder
  stays on the host, bind-mounted at its *identical* absolute path — so the file
  tree, git, viewers, and agent session-resume keep reading host bytes, which is
  what makes it a toggle rather than a migration. Closing a tab reaps its
  in-container processes.
- **Remote SSH** — see
  [Remote machines & HPC clusters](#remote-machines--hpc-clusters-the-second-differentiator).
- **Virtual machine** *(chosen at project creation, not toggled later)*: the
  strongest tier. A QEMU/KVM guest boots, exposes SSH on a forwarded loopback
  port, and from there is an ordinary remote project — with **no shared
  filesystem**, an inverted sync posture, and an egress switch. *(Implemented;
  never live-booted.)*

Local agent tabs also have a default-on **agent fence**: bubblewrap on Linux
and `sandbox-exec` on macOS, with writable access limited to allowed project
roots and required agent state. An unavailable Linux fence blocks the launch;
Windows reports that no fence is available. Tabtivity controls the project's
container and the tab's location (local / primary host / worker). The agent's
permission mode is selected in its own CLI; Tabtivity has no Plan/Auto toggle.

## Workspace apps

Roles Tabtivity used to hand off to an external app now have in-app surfaces, on
the same reasoning each time: what sits behind the button is a list and a
handful of verbs, and Tabtivity can render a list. Where a link still needs an
app — a `mailto:` or `webcal:` from a terminal or the file tree — the router
opens the in-app surface when it is enabled and falls back to your configured
external app when it is not.

**Some of these are experimental and off by default** — the browser
(`web_browser`), the deck presenter (`deck_presenter`), and Python run/debug
(`python_run_debug`). Turn each on under Settings → System → Experimental. Mail
(`mail_client`) is on by default; Settings → Workspace & apps → Mail switches
it off. Debug mode no longer turns the others on; a profile that had Debug mode
on before this change keeps the ones it was showing, ticked.

- **Mail** *(IMAP/SMTP)*: a full client over the whole window — folders, message
  list, compose/reply, attachments (saved into the active project by opaque id,
  never by path), and keyword filter rules. Two independent
  encryption tracks: the **local store** is sealed value-by-value with
  XChaCha20-Poly1305, each ciphertext bound to its own row, so a backup or a
  cloud-synced copy carries no readable subject lines; and **OpenPGP**
  (Curve25519 only, by decision) handles what the sender did before the message
  left their machine. Message HTML is sanitized and rendered in a script-less
  sandboxed frame, always in the order *decrypt → parse → sanitize → render*.
  An opt-in **local-model** assistant (Ollama) can summarize or draft — on
  device, or not at all — and, per account, continue the sentence you are
  typing in a reply (`Tab` takes it). PDF attachments preview inside the mail
  pane.
- **Calendar**: month, week/time-grid, and agenda views; drag to create; alarms
  and reminders; `.ics` import (with a review step) and export. **CalDAV
  accounts** sync against a real server — a sync merges by resource URL rather
  than replacing, so a local edit is never silently overwritten. Two-way push
  is opt-in per account, with a conflict dialog; mail and CalDAV accounts can
  also wait for a required VPN before connecting.
- **To-do board**: a Trello-style board of cards in columns, with steps, tags,
  and due dates. The cards *are* the calendar's tasks — one store, not a second
  one — flanked by an agenda rail and an urgent-mail rail.
- **Browser**: a reader-mode tab (text and images, **no scripts**) behind the
  same sanitizer and SSRF guards as mail, with a security chip, a start page,
  and downloads. Settings → Browser can opt into live pages, which open in a
  separate Tabtivity webview window with an ephemeral profile and no Tabtivity IPC
  privileges. Live pages run scripts; reader mode stays script-free. Opening
  the page in your external browser is also available.
- **Print manager**: every printer this machine knows, its queue, and the verbs
  — pause/resume a printer, cancel a stuck job, send a test page. CUPS on
  Linux/macOS, PowerShell on Windows; read-only by default, and a missing print
  system is reported as a state rather than an error. Native viewers have a
  print preview with copy count and document-specific settings; PDFs support
  `Ctrl+P` (or right-click a page → Print from here), a page range edits the
  page strip, and the preview follows its submitted job through the queue; it
  also prints two-sided, several pages per sheet, or as a booklet. A project
  agent can ask to print one of its PDFs: the request opens in this preview
  and prints only after **Approve & print**.
- **Agent Skills library**: browse `SKILL.md` catalogs from git sources and
  one-click install a skill into a project's `.claude/skills/` or into the
  personal scope — the Tabtivity-wide agent layer (`<state_dir>/agent-global`),
  laid into every agent home, so every project here sees it.
  Claude-only.
- **Deck presenter**: lay slides over a PDF or a LaTeX base, then present with
  speaker notes, a timer, and a second audience display or window.
- **Agent tools for the calendar and the board (MCP)**: an agent opened in the
  root console (`Ctrl+Shift+R`) — a cloud CLI, or a **local Ollama model**
  behind a tool-capable CLI — gets Tabtivity's own tools and can manage these
  surfaces for you: "add a calendar entry on Friday at 14:00, one hour",
  "move every event of that calendar into the other one", "put a card on the
  board for project X", "what did I finish this week?". The calendar tools list,
  add, edit, move, and delete events (a CalDAV-backed calendar pushes them as it
  would a dialog edit); the board tools add, edit, complete, reopen, move, and
  delete cards through the same gestures a drag uses; plus read-only sweeps —
  which projects have uncommitted work, what is out of sync with its host, last
  week's time and usage. **Mail tools** come with their own switch in Settings → Agents → Root console
and MCPs, and a cloud agent can then only write drafts, never read mail. The tools live on a loopback endpoint behind a per-run bearer token
  that is never written to disk, and **no project's agents ever get them**. One
  switch in Settings turns it all off without a restart: new root agents are
  handed nothing and the ones already running are refused. Inside the mail,
  calendar or board window, `Ctrl+1`–`9` (or its ✦ button) dock such a root
  agent in a column beside the app, so you watch its entries land as you ask.
- **Daily recap**: a private, local-only summary of your day — which agents and
  models you used, prompts asked, shell commands, file churn, commits, and time
  per project. It opens once on the first launch of each day. Nothing leaves the
  machine and nothing is uploaded anywhere.

## Files, viewers, and editing

Drag a file from the tree onto a subwindow's tab bar to open it in a tab; the
viewer is chosen by extension. In-progress types open in the external default
app until they land.

| Viewer | Extensions | Status | Notes |
| ------ | ---------- | ------ | ----- |
| **Text / code** | `.txt` `.py` `.ts`/`.tsx` `.cpp` `.rs` `.java` `.toml` + many more, plus extensionless files like `Dockerfile` | ✅ Shipping | Editable editor: line-number gutter, syntax highlighting with a spec per language (JS/TS + JSX, C/C++, Java, C#, Kotlin, Swift, Go, Rust, Python, Ruby, PHP, Lua, Perl, R, Haskell, Elixir, shell, SQL, …), Tab/Shift+Tab indent, undo/redo (`Ctrl+Z`/`Ctrl+Shift+Z`), find (`Ctrl+F`) and find-and-replace (`Ctrl+R`) with match nav + case toggle, save (`Ctrl+S`); unsaved lines marked; non-destructive auto-reload banner; opt-in local autocomplete and dictionary spell check. |
| **Markdown** | `.md` `.markdown` `.mdx` | ✅ Shipping | Rendered preview with an Edit/Preview toggle; links to local files are clickable. Fenced `mermaid` code blocks render as diagrams and `$…$`/`$$…$$` as math (KaTeX with `trust: false`, mermaid script-free). Remote images load only on request. |
| **YAML / JSON** | `.yaml` `.yml` `.json` | ✅ Shipping | Editable structure tree with a Tree/Source toggle: retype a value, rename a key, add a key or list item (with a type picker), reorder, delete. Both of YAML's syntaxes are first-class — block (`key:`) and flow (`{a: 1}`, which is exactly JSON, on one line or spread over many) — and each keeps the style it is written in. The tree edits the file's own text, so comments, quoting and layout survive an edit; it withholds the affordance rather than botch a construct it can't rewrite (anchors, merge keys). Source is the full code editor. |
| **BibTeX bibliography** | `.bib` `.bibtex` | ✅ Shipping (untested) | Card list with a Cards/Source toggle: one card per entry, its `field = {value}` pairs as editable rows. Retype a value, rename a field or the citation key, change the entry type, add or delete a field, delete an entry, add a new entry, copy a citation key. A filter box searches every key, type and field value (a real bibliography is thousands of records), and cards fold individually — both survive reopening the tab. Like the YAML tree it edits the file's own text, so field order, brace-protected `{DNA}` capitalization, `"…"` quoting, alignment and `%` comments survive an edit; a value it can't rewrite safely (a `@string` macro, a `#` concatenation) is shown read-only rather than mangled, and text outside every entry is reported rather than hidden. Duplicate citation keys are flagged. Source is the full code editor. |
| **LaTeX** | `.tex` | ✅ Shipping | Opens as a **single workspace tab per document**: a left sidebar of the main file's `\input` children and graphics switches the center in-tab, and the compiled PDF opens as its own tab tied to the source. Code editor + compile (when a TeX engine is on `PATH`, shell-escape stripped); `\ref`/`\cite` completion from `\label` keys and `.bib` entries; parsed compile errors jump to the line; bidirectional SyncTeX sync across tiled or detached panes. `Ctrl+Click` anywhere on an `\input{…}`-style command opens that file (no compile needed); elsewhere it jumps to that spot in the PDF, once one has been compiled. Compile always rebuilds (latexmk `-g`), even when latexmk sees nothing changed. Typeset fragment hover previews and Beamer overlay controls have project-wide toggles; build with `Ctrl+Shift+B`. |
| **PDF** | `.pdf` | ✅ Shipping | Rendered with a themed zoom toolbar. Blacking text out (untested) is a real redaction, not a black rectangle: drag over anything — or search and black out every hit in one click — and saving *rasterises* the pages you marked, so the covered text is gone from the file rather than hidden under a shape that any copy, extract or annotation delete would lift. Only marked pages are flattened; the rest keep their text. Marks are undoable, follow the page if you reorder it, and touch the file only when you confirm the save. A PDF with form fields can be filled in (untested): text fields, check boxes, radio buttons and lists, Tab walking every field. |
| **Presentation deck** | `.tabdeck.json` (older `.eldeck.json` still opens) | ✅ Shipping (experimental, untested) | Native slide authoring over a PDF or LaTeX base: layered objects, build steps, speaker notes, and PDF export. Present in-tab or across two displays. Behind `deck_presenter`. |
| **Images** | `.png` `.jpg` `.bmp` `.webp` … | ✅ Shipping | Zoom-to-cursor / pan; draggable out as an OS drop source. An **Annotate** overlay adds freehand pen, rectangle, arrow, and text markup with colour/width controls, undo, and clear, then flattens it into a saved copy (`…-annotated.png`, or overwrite for a `.png`). |
| **Animated GIF** | `.gif` | ✅ Shipping | Frame-level transport on top of the image viewer's zoom/pan: play/pause, frame stepping, scrubber, playback speed, loop toggle, frame/delay readout. Decoded in-app (pure LZW decoder), so it works over SFTP too; a GIF the decoder can't handle degrades to the native animated `<img>`. |
| **Table / CSV** | `.csv` `.tsv` | ✅ Shipping | Editable cells and headers, row insertion/deletion, undo/redo, save/autosave, delimiter detection/override, filtering, sorting, and resizable columns. Edits preserve untouched source text, quoting, and line endings; only visible rows are rendered. |
| **Jupyter notebook** | `.ipynb` | ✅ Shipping | Read-only render of cells top-to-bottom — markdown cells, Python-highlighted code cells, and their classified outputs. |
| **Diff / patch** | `.diff` `.patch` | ✅ Shipping | Unified or side-by-side Split view (remembered), word-level change marks, ↑/↓ (or N/P, F7) to walk the changes, and a file index for a patch of several files; the agent Chat's Diffs view uses the same viewer. |
| **TensorBoard runs** | `events.out.tfevents.*`, or a folder via **Open as training runs** | ✅ Shipping (untested) | One chart per scalar tag, grouped by prefix with a filter, smoothing, step/relative/wall-time axis and log scale; follows a run while it writes. |
| **OpenDocument Text** | `.odt` | ✅ Shipping | Read-only: unzips the archive and renders `content.xml` to a safe HTML subset (headings, lists, tables, images). |
| **Spreadsheet** | `.xlsx` `.xls` `.xlsm` | ✅ Shipping | Read-only backend reader (calamine) into the sortable/filterable table grid, with a sheet picker. |
| **SQLite** | `.db` `.sqlite` `.sqlite3` | ✅ Shipping | Read-only table browser: table list + paged row grid. |
| **HTML / SVG** | `.html` `.htm` `.svg` | ✅ Shipping | Editable source editor with a sandboxed (no-script) live preview, Preview ⇄ Source toggle. |
| **Audio / video** | `.mp3` `.mp4` `.webm` `.wav` … | ✅ Shipping | Native in-tab `<audio>`/`<video>` player. |

Other office formats (`.docx`, `.pptx`, `.ods`, …) open in their external
default app. Viewer behaviour is configured per file type under the file panel's
**Project settings → Native Viewers**: the per-type autocomplete and spell-check defaults (each tab
can override them from its header) plus a global autosave switch. The text/LaTeX/Markdown editors carry an `A−`/`A+` text-size control
(`Ctrl` +/−, `Ctrl`+0 to reset; scales the Markdown preview too), persisted
per file type. Every viewer remembers where you left off — editor/PDF scroll
position, PDF/image zoom, and image pan persist per tab, so reopening a file (or
restarting Tabtivity) restores your position instead of jumping to the top.

- **File side panel**: place it on either side; its closed edge rail opens
  Files, Git, Apps, or Agents on hover or click. Browse, open, create, rename,
  delete, copy/cut/paste, and reveal project files, with a breadcrumb trail and
  per-file git status
  markers (modified, untracked, staged, committed-but-unpushed, ignored). A
  **Git** view shows the current branch, clickable branch pills for checkout,
  and a commit list whose entries open an editable commit-message window (amend
  HEAD, agent-generated messages, or checkout); the Git bar stages single
  files and publishes or tracks a branch. The tree's search box finds files by
  name or searches their contents, and every hit jumps straight into the in-app
  viewer. A **Project docs** group gathers `AGENTS.md`, `README.md` and the
  other standard files (a missing one's row creates it from its template, and
  **Agent memory** previews what Claude Code and Codex keep). The panel can be
  pinned open instead of hover-revealed; further views list agents, sessions,
  archived tabs, tracked external windows and more, and the wide file list's
  columns resize by dragging their headers. Ctrl+click on a path in a terminal
  reveals it in the tree, and a file dragged out of the window goes into
  another app.
- **Downloads and project captures**: browse configured download source folders
  in the file panel and move/copy files into a project. Screenshots and saved
  mail attachments use Tabtivity-prefixed, ignored project folders; Tabtivity does
  not rewrite another browser's preferences or download directory.
- **Local autocomplete (opt-in, private)**: in the editable text/LaTeX/markdown
  viewers, a **local Ollama** model completes after a pause (**Auto**, with an
  adjustable delay) or on `Ctrl+Space` (**On request**); `Tab` accepts,
  `Ctrl+→` takes one word, `Esc` dismisses. It is OFF by default; each editor
  tab has its own **Autocomplete** toggle + length-mode (Sentence/Block/Scope)
  in the header that overrides the per-type default, and the bar can load a
  local model when none is in memory. With the local provider nothing is sent
  anywhere; the experimental **Copilot** provider is the one remote choice.
- **Dictionary spell check**: a model-free Hunspell provider checks prose in
  the native editors, with downloadable language dictionaries and a personal
  dictionary; code, TeX commands, and other non-prose regions are skipped.
- **Python run and debug** *(experimental, off by default)*: run or debug a `.py`
  file straight from the viewer — breakpoints, `pdb`, and go-to-definition
  included. The tab opens against the
  interpreter the backend ranks highest (project venv, then the rest); the
  frontend does not second-guess that ranking.

## Interface and learning

- **Hover-revealed panels**: the file side panel appears on
  pointer hover and disappears when the pointer leaves, keeping the center
  terminal unobstructed; the side panel can also be pinned permanently open.
  In fullscreen the top bar hides until the pointer reaches the top edge, or
  stays pinned.
- **Lantern interface**: Settings → General → Interface switches between
  Classic and **Lantern**, which restyles the same window: lamps show each
  agent tab's state, the **Quay** row under the header gathers what waits on
  you, the **Tide** strip along the bottom shows the past and next hours,
  holding a lamp opens a **bloom** (answer, open, stop, continue elsewhere),
  and `Ctrl+K` opens as the **Beam** (`>` actions only, `?` asks Tabby).
  **Calm motion** stills its animations.
- **Appearance and responsiveness**: a Theme Customizer with saved presets,
  Tabtivity navigation and shortcut help, Fast mode, and Energy Saver. Hidden
  viewers suspend background work and hidden terminals buffer output until
  shown. Settings groups less frequently changed controls under Advanced
  options and reopens on the page you left; each popped-out window can have
  its own zoom.
- **Network indicator**: probes connectivity and shows online/offline plus wired
  or wireless state.
- **Keyboard shortcuts**: `F11` toggles fullscreen; `F9` toggles panels while
  Tabtivity is focused. A bare `Super` also toggles panels where the desktop does
  not claim that key (GNOME, KDE, and Windows do).
- **Guided tour and lessons**: a first-run tour plus ~30 step-by-step lessons
  that anchor onto the real UI — adding a project, arranging tabs, the YAML and
  PDF viewers, TeX workspaces, the presenter, Python run/debug, the browser,
  printing, calendar, the to-do board, mail, the daily recap, installing an
  agent or a local model, the Skills library, project boxes, container and VM
  projects, SSH projects and OpenVPN, extending a local project onto a host,
  compute machines, persistent sessions, the HPC pipeline, and Mobile.
- **Five languages**: every user-facing string goes through one place
  (`src/lib/i18n/`) — English, German, Spanish, French, and Italian, with
  English as the source of truth and the fallback.
