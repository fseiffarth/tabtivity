<p align="center">
  <img alt="Tabtivity logo" src="src/assets/logo-disc.svg" width="240">
</p>

**Tabtivity** — *A tab for each project. A tab for everything in it.*

# You open projects, not applications

[![CI](https://github.com/fseiffarth/tabtivity/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/fseiffarth/tabtivity/actions/workflows/ci-cd.yml)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/License-MIT%20OR%20Apache--2.0-yellow.svg)](#license)
[![Release](https://img.shields.io/github/v/release/fseiffarth/tabtivity)](https://github.com/fseiffarth/tabtivity/releases)
![Status: Alpha](https://img.shields.io/badge/status-alpha-orange)
![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-blue)
![Mobile](https://img.shields.io/badge/mobile-phone%20%7C%20iPad-blueviolet)
![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri)

[![Tabtivity in 90 seconds: projects, any agent and local models, the Chat view, split tabs, Git, remote runs, agents that message each other, PDF markup, the cockpit, Tabby and voice, the phone and iPad app, mail and calendar](screenshots/promo.gif)](screenshots/promo.mp4)

▶ **[Watch the 90-second promo with sound](screenshots/promo.mp4)** · made with Tabtivity, by an AI agent working in a Tabtivity tab ([source](docs/promo/))

## What is Tabtivity?

Tabtivity is a desktop app that keeps each of your projects in its own space.
A project holds its windows, files, apps, Git state, layout and AI agent
terminals. When you switch projects, all of that switches with it: the new
project's windows come forward and the old project's windows move out of the
way until you come back.

It is built on three ideas:

- **One project, one desktop.** Picking a project brings back everything that
  belongs to it, and only that. Need two projects at once? Put them in a
  *box*: it acts like one project with a shared desktop, file tree and agent
  tabs, and you can split it again later.
- **One project, any machine.** A project can run on another computer over
  SSH, including an HPC cluster. Its agents, shells and jobs run there, while
  the file tree, viewers and Git views work as if it were local. Nothing is
  mounted, a project can use several machines at once, and long runs keep
  going if the connection drops or you close your laptop. SLURM jobs are
  started from the same window.
- **Every agent on your phone.** The optional **Tabtivity Mobile** app shows
  your agent and shell tabs on a phone or iPad, over your own private
  Tailscale network. See what an agent is doing, answer it from another room,
  or mark up a PDF it made with the Apple Pencil and send the marks back. It
  works for every agent Tabtivity runs (Claude, Codex, Gemini, Qwen, Grok,
  Cursor, Copilot, OpenCode and more), with no vendor server in between.

Tabtivity runs on Linux, Windows and macOS. Linux with X11 is the main
platform and is used daily on Ubuntu; Windows is partly tested and macOS is
untested (see [Platform support](#platform-support)).

### Is it for you?

| **Tabtivity fits if you…** | **Look elsewhere if you…** |
| --- | --- |
| work on several projects and want each one to bring back its own windows, files, apps and agents. | want a platform that runs agents on its own for days, checking and fixing their work without you. |
| work on remote machines or an HPC cluster over SSH and want to reconnect easily and spread work across machines. | want the app to plan and manage your agents' work. Tabtivity is a workspace you steer, not an agent scheduler. |
| want to check on or answer your agents from your phone or iPad. | |
| use many models side by side (Claude, OpenAI, Meta, Google, …) and are tired of hunting for the right agent tab. | |

### How it compares

- **Agent managers** (Vibe Kanban, Conductor, Claude Squad, the Claude Code
  desktop app) run agents inside one repository but know nothing about your
  desktop.
- **T3 Code** is closest: one interface for many agent CLIs, phone apps and
  remote agents. But its projects stop at the repository and its chats, not
  the windows, files and cluster jobs around them.
- **KDE Activities, virtual desktops, tmux and `workon` scripts** each cover
  one piece, without the idea of a project.
- **Remote tools** (VS Code Remote, JupyterHub) connect one editor to one
  machine.
- **Vendor phone apps** reach only their own agent, through their own server.

Tabtivity fills the gap between these, and you can run it next to an agent
manager instead of replacing it.

## Get started

1. **Install it.** Download a package from the
   [latest release](https://github.com/fseiffarth/tabtivity/releases/latest)
   (see [Download](#download)) or [build it yourself](#building-from-source).
   On Linux, agent tabs also need `bubblewrap`; if it is missing, the first
   agent tab offers to install it in one click.
2. **Add a project.** Click **+** in the project bar.
   - **New project** creates `~/tabtivity/projects/<name>/` with Git, an
     agent instructions file (`AGENTS.md`) and a `README.md` already set up.
   - **Import project** adds a folder you already have. It can stay where it
     is, or be copied or moved.
3. **Start working.** A new project opens with a tab running your default
   agent. Change the default in **Settings**. Any new tab can use a different
   agent or a plain shell.
4. **Add the agents you use.** **Settings → Manage CLIs** lists the agent
   CLIs Tabtivity knows (Claude, Codex, Gemini, Vibe, Qwen, OpenCode,
   Copilot, …). Install one with one click, no admin rights needed, and it
   appears in every tab's **+** menu. **Update all** keeps them current.
   For a CLI that isn't listed, choose **＋ Add agent…** and give it a name
   and the command to run
   ([details](docs/guide/features.md#agent-clis-resume-and-tools)).
5. **Switch projects.** Click another project. Its windows, tabs, files and
   layout come back, and the previous project waits until you return.
6. **Go further when you want.** Connect a project to an
   [SSH host or HPC cluster](docs/guide/features.md#remote-machines--hpc-clusters-the-second-differentiator),
   or turn on [Tabtivity Mobile](docs/guide/features.md#every-agent-from-your-phone-the-third-differentiator)
   in **Settings** (needs Tailscale) to reach your agents from a phone or
   iPad.

## What it can do

- **[Project desktop](docs/guide/features.md#project-desktop-the-first-differentiator)**:
  each project's windows are put away and brought back as a group (X11, KDE
  Wayland, Windows, macOS). Also: tracking of outside windows, default apps
  per project, and time tracking.
- **[Remote machines and HPC clusters](docs/guide/features.md#remote-machines--hpc-clusters-the-second-differentiator)**:
  run projects on an SSH host without mounting anything, keep a local copy in
  step through Git, add extra worker machines, keep sessions alive through
  dropped connections with tmux, and start SLURM jobs from the app.
- **[Agents on your phone or iPad](docs/guide/features.md#every-agent-from-your-phone-the-third-differentiator)**:
  a list of which agents are working, waiting or done; a chat view and a
  touch terminal; files your agents send you; read-only project files; and
  PDF markup with a finger or the Apple Pencil that goes straight back to the
  agent.
- **[Agents and terminals](docs/guide/features.md#agents-and-terminals)**:
  30 built-in agent CLIs, your own CLIs, and local models through Ollama.
  Tabs pick up their conversation again after a restart. There is a chat view
  over the terminal (with diffs you can comment on line by line), dictation
  and read-aloud that run on your computer, scheduled prompts, tabs you can
  split or pop out, agents in one project that can message each other, and
  experimental checkpoints that undo an agent's file changes. Local agents
  always run in a sandbox (the *agent fence*). **Tabby**, a chat assistant
  in the side panel, can search the web but cannot see your files.
- **[Projects and boxes](docs/guide/features.md#projects-and-boxes)**:
  join projects into a box for a while, publish a project to GitHub or GitLab
  in one click, and run projects in a
  [container or a virtual machine](docs/guide/features.md#isolation-tiers-container-and-vm).
- **[Built-in apps](docs/guide/features.md#workspace-apps)**: mail (stored
  encrypted, with OpenPGP), a calendar (CalDAV), a to-do board, a reading-mode
  browser, a print manager, a slide presenter and a private daily summary.
  Several are experimental and off by default.
- **[Files and viewers](docs/guide/features.md#files-viewers-and-editing)**:
  view and edit code, Markdown, YAML/JSON, BibTeX, LaTeX (with SyncTeX), PDF
  (with real redaction), images, tables, notebooks, spreadsheets, SQLite and
  more, without leaving the app.
- **[Interface and learning](docs/guide/features.md#interface-and-learning)**:
  themes you can customize, a guided tour with more than 30 lessons, full
  keyboard control with keys you can change, built-in help that your agents
  can read too, and five languages (English, German, French, Spanish,
  Italian).

The full tour is in **[docs/guide/features.md](docs/guide/features.md)**.

### Which agents do more than run in a terminal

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
  restart; a custom agent can bring its own resume option
  ([details](docs/guide/features.md#agent-clis-resume-and-tools)).

## Download

Get the newest version from the
[latest release](https://github.com/fseiffarth/tabtivity/releases/latest)
(older ones are on the [Releases page](https://github.com/fseiffarth/tabtivity/releases)):

| System | File |
| --- | --- |
| Linux, any distribution | `.AppImage` (runs without installing) |
| Debian / Ubuntu | `.deb` |
| Windows | `.exe` installer |
| macOS (Intel and Apple Silicon) | `.dmg` |

**macOS:** the app is not signed by Apple, so macOS says it is "damaged" or
"cannot be opened". After dragging Tabtivity into Applications, run this once
in Terminal:

```sh
xattr -dr com.apple.quarantine /Applications/Tabtivity.app
```

**Older Linux:** the Linux packages need glibc 2.39 or newer (Ubuntu 24.04+,
Debian 13+, Fedora 40+). If you see `GLIBC_2.39 not found`, your system is too
old for the package; [build from source](#building-from-source) instead.

**Updates:** **Settings → Updates** checks for a newer version and can
download and install it. It only checks when you open that screen, never in
the background, and you decide when to restart. If you installed the `.deb`
(or through any other package manager), it downloads the update but you
install it yourself.

### Optional tools

The app needs nothing extra, with one exception: on Linux, agent tabs run in a
sandbox called bubblewrap and won't start without it
(`sudo apt install bubblewrap`; the app offers to install it for you).

Everything else below is only needed for the feature it names:

| Feature | What to install |
| --- | --- |
| Remote / SSH / HPC projects | OpenSSH only (no `sshfs`, no FUSE). On the remote machine: `tmux`, so sessions survive. For hosts behind a VPN: `openvpn` on your computer |
| Container projects | Docker |
| Virtual machine projects | QEMU/KVM |
| Print manager | CUPS on Linux and macOS; nothing on Windows |
| Tabtivity Mobile | Tailscale on your computer and on the phone or iPad |
| Reading agent answers aloud (Linux) | speech-dispatcher. Dictation needs nothing: its speech model installs from inside the app |
| Local-model features (Vibe tabs, autocomplete, the mail assistant, the root console's agent tools; all off by default) | Ollama |

### Platform support

| Platform | Status | Notes |
| --- | --- | --- |
| **Linux — X11** | Yes, used daily on Ubuntu | Main platform. |
| **Linux — KDE Wayland** | Yes | Each project gets its own virtual desktop (KDE 5 and 6). |
| **Linux — other Wayland** | Partly | No switching of desktops; terminals and files work. |
| **Windows** | Partly tested | No agent sandbox and no tmux. |
| **macOS** | Untested | Builds and passes tests in CI. Hides whole apps, not single windows. |
| **Phone / iPad** | Yes | Tabtivity Mobile, a web app over your own Tailscale network. |

Details and current limits per platform:
[docs/guide/platforms.md](docs/guide/platforms.md).

## Building from source

Three steps: install the tools, get the code, start the app. The first start
compiles everything and takes several minutes; later starts are quick.

### 1. Install the tools

Everyone needs **Rust** (install it from [rustup.rs](https://rustup.rs)) and
**Node.js 24** ([nodejs.org](https://nodejs.org)). Then, for your system:

**Linux** (Debian / Ubuntu):

```bash
sudo apt install build-essential pkg-config cmake libclang-dev \
    libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
    librsvg2-dev libssl-dev libasound2-dev
```

**macOS**:

```bash
xcode-select --install
brew install cmake
```

**Windows 10/11**: install
[Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)
and tick **Desktop development with C++** in its installer. Then:

```powershell
winget install Kitware.CMake LLVM.LLVM
```

### 2. Get the code

```bash
git clone https://github.com/fseiffarth/tabtivity.git
cd tabtivity
npm ci
```

### 3. Start the app

Linux and macOS:

```bash
npm run tauri:dev
```

Windows:

```powershell
npx tauri dev --no-watch
```

(`npm run tauri:dev` does not work on Windows: it first runs a bash script.)

To build an installable release instead, run `npm run tauri:build`.

**If the build fails**, the usual cause is a missing tool from step 1. An
error that mentions *libclang* or *cmake* means LLVM/`libclang-dev` or CMake is
missing; install it and run the command again. More on development builds,
packaging and where Tabtivity keeps its data:
[docs/guide/building.md](docs/guide/building.md).

## Documentation

- [Features](docs/guide/features.md) — the full feature tour
- [Platforms and current limits](docs/guide/platforms.md)
- [Building, development and storage](docs/guide/building.md)
- [Setting up a server](docs/guide/server.md) — run Tabtivity on one Linux
  machine for a few people, used from a browser or phone (experimental)
- [User help](docs/help/) — setup and troubleshooting per feature, also
  readable from inside the app
- [DOCUMENTATION.md](DOCUMENTATION.md) — architecture, data schemas, behavior
- [STATUS.md](STATUS.md) — what has been live-verified ·
  [ROADMAP.md](ROADMAP.md) — remaining work ·
  [VISION.md](docs/VISION.md) — the long-term strategy

## License

Tabtivity is dual-licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE) or
  <http://www.apache.org/licenses/LICENSE-2.0>)
- MIT license ([LICENSE-MIT](LICENSE-MIT) or
  <http://opensource.org/licenses/MIT>)

at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted
for inclusion in the work by you, as defined in the Apache-2.0 license, shall be
dual-licensed as above, without any additional terms or conditions.
