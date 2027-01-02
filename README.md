<p align="center">
  <img alt="Tabtivity logo" src="src/assets/logo-disc.svg" width="240">
</p>

**Tabtivity** — *A tab for each project. A tab for everything in it.*

# Mark it up. Talk it through. Your agent does the rest.

[![CI](https://github.com/fseiffarth/tabtivity/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/fseiffarth/tabtivity/actions/workflows/ci-cd.yml)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/License-MIT%20OR%20Apache--2.0-yellow.svg)](#license)
[![Release](https://img.shields.io/github/v/release/fseiffarth/tabtivity)](https://github.com/fseiffarth/tabtivity/releases)
![Status: Alpha](https://img.shields.io/badge/status-alpha-orange)
![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-blue)
![Mobile](https://img.shields.io/badge/mobile-phone%20%7C%20iPad-blueviolet)
![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri)

[![Tabtivity in 90 seconds: projects, any agent and local models, the Chat view, split tabs, Git, remote runs, agents that message each other, PDF markup, the cockpit, Tabby and voice, the phone and iPad app, mail and calendar](screenshots/promo.gif)](screenshots/promo.mp4)

▶ **[Watch the 90-second promo with sound](screenshots/promo.mp4)** · made with Tabtivity, by an AI agent working in a Tabtivity tab ([source](docs/promo/))

⬇ **[Download the latest release](https://github.com/fseiffarth/tabtivity/releases/latest)** for Linux, Windows or macOS ([which file?](#download))

## What is Tabtivity?

Tabtivity is a desktop app for working with AI agents on your own files. Draw
on a document the way you would on paper, or chat in plain words. The agent
makes the change, asks when a mark is unclear, and you approve the result.

Around that, each of your projects has its own space: its windows, files, apps,
Git state, layout and agent tabs. Switch projects and all of that switches with
it.

## Highlights

<table>
<tr>
<td width="50%" valign="top">

### Mark it up like paper

Strike out, circle and scribble on a PDF, a picture, a Markdown page or a web
page, and press **Send to agent**. The agent edits the source, asks about marks it
cannot read, and ticks off what it has done. In a git project, Undo takes back a
whole round on a document.

[Markup](docs/help/pdf-and-markup.md#marking-up-a-pdf-for-an-agent)

</td>
<td width="50%" valign="top">

### Chat instead of a terminal

The Chat view shows an agent's work as a conversation: its answers, its
questions as buttons, and its file changes to comment on line by line. The
terminal is one click away when you want it.

[Chat view](docs/help/agent-clis.md#talk-to-an-agent-as-a-chat)

</td>
</tr>
<tr>
<td width="50%" valign="top">

### A project is a whole desktop

Switching projects brings back its windows, apps, files, layout and agents,
and moves the previous project's out of the way. Need two at once? Join them
in a *box*.

[Project desktop](docs/guide/features.md#project-desktop-the-first-differentiator) ·
[Boxes](docs/guide/features.md#projects-and-boxes)

</td>
<td width="50%" valign="top">

### Every agent, side by side

30 built-in agent CLIs (Claude, Codex, Gemini, Copilot, OpenCode, …), your own
CLIs, and local models through Ollama. Run several at once, see which one needs
you, and let them message each other.

[Agents and terminals](docs/guide/features.md#agents-and-terminals)

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Remote machines as if local

Run a project over SSH on one machine, several, or an HPC cluster with SLURM.
Nothing is mounted, jobs survive a dropped connection, and files, viewers and
Git work as they do at home.

[Remote machines and HPC](docs/guide/features.md#remote-machines--hpc-clusters-the-second-differentiator)

</td>
<td width="50%" valign="top">

### Your agents on your phone

See who is working or waiting, and answer from another room. On an iPad, mark
up a PDF with the Apple Pencil. It runs over
your own Tailscale network, with no vendor server.

[Tabtivity Mobile](docs/guide/features.md#every-agent-from-your-phone-the-third-differentiator)

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Sandboxed by default

On Linux and macOS, a project's local agents can write to the project but not
to your home folder or your own CLI config. If the sandbox is missing, the
agent does not start. Windows has no sandbox yet; use a container there.

[Agent sandbox](docs/help/agent-clis.md#the-agent-sandbox-and-agent-homes) ·
[Containers and VMs](docs/guide/features.md#isolation-tiers-container-and-vm)

</td>
<td width="50%" valign="top">

### The work around the code

View or edit PDF, LaTeX, Markdown, notebooks, tables and 3D models in the same
window. Mail, calendar, a to-do board and a print manager are there if you
want them. Dictation and read-aloud run on your computer.

[Viewers](docs/guide/features.md#files-viewers-and-editing) ·
[Workspace apps](docs/guide/features.md#workspace-apps)

</td>
</tr>
</table>

**Open source, no account.** MIT or Apache-2.0, and it checks for updates only
when you ask.

**You steer.** Tabtivity is a workspace, not an agent scheduler. If you want
agents to plan and run work on their own for days, it can run next to such a
tool.

## Get started

1. **Install it** from the [latest release](#download) or
   [build it yourself](#building-from-source).
2. **Follow How to start**, which opens on the first launch. It installs an
   agent and signs you in. You need an account with an AI provider, or a local
   model through Ollama.
3. **Try the practice page**: the last page of How to start opens a small
   project with a page full of mistakes. Mark it, press **Send to agent**, and watch
   the agent fix it.
4. **Add your own project**: click **+** in the project bar to create one or
   import a folder you already have.
5. **Go further** when you want: connect a project to an
   [SSH host or HPC cluster](docs/guide/features.md#remote-machines--hpc-clusters-the-second-differentiator),
   or turn on [Tabtivity Mobile](docs/guide/features.md#every-agent-from-your-phone-the-third-differentiator)
   in **Settings**.

## Download

| System | File |
| --- | --- |
| Linux, any distribution | `.AppImage` (runs without installing) |
| Debian / Ubuntu | `.deb` |
| Windows | `.exe` installer |
| macOS (Intel and Apple Silicon) | `.dmg` |

On Linux, agent tabs need `bubblewrap` (the first agent tab offers to install
it). The packages need glibc 2.39+ (Ubuntu 24.04+). The macOS app is not
notarized by Apple: see [Installing](docs/guide/platforms.md#installing) for the
one-line fix, updates and the optional tools each feature needs.

**Platforms:** Linux with X11 is the main platform, used daily on Ubuntu; KDE
Wayland works; Windows is partly tested and macOS is untested
([details](docs/guide/platforms.md)).

## Building from source

Needs [Rust](https://rustup.rs), [Node.js 24](https://nodejs.org) and your
system's build tools (on Debian/Ubuntu:
`sudo apt install build-essential pkg-config cmake libclang-dev libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libasound2-dev`).

```bash
git clone https://github.com/fseiffarth/tabtivity.git
cd tabtivity
npm ci
npm run tauri:dev      # Windows: npx tauri dev --no-watch
```

macOS and Windows tool setup, release builds and troubleshooting:
[docs/guide/building.md](docs/guide/building.md).

## Documentation

- [Features](docs/guide/features.md) — the full tour, including what each
  agent CLI supports
- [Platforms, installing and current limits](docs/guide/platforms.md)
- [Building, development and storage](docs/guide/building.md)
- [Setting up a server](docs/guide/server.md) (experimental)
- [User help](docs/help/) — also readable from inside the app
- [DOCUMENTATION.md](DOCUMENTATION.md) — architecture, data schemas, behavior
- [STATUS.md](STATUS.md) · [ROADMAP.md](ROADMAP.md) · [VISION.md](docs/VISION.md)

## License

Dual-licensed under [Apache-2.0](LICENSE-APACHE) or [MIT](LICENSE-MIT), at
your option. Unless you explicitly state otherwise, any contribution
intentionally submitted for inclusion in the work by you, as defined in the
Apache-2.0 license, shall be dual-licensed as above, without any additional
terms or conditions.
