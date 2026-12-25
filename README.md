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

⬇ **[Download the latest release](https://github.com/fseiffarth/tabtivity/releases/latest)** for Linux, Windows or macOS ([which file?](#download))

## What is Tabtivity?

Tabtivity is a desktop app that keeps each of your projects in its own space:
its windows, files, apps, Git state, layout and AI agent tabs. Switch projects
and all of that switches with it.

## Highlights

What sets Tabtivity apart from agent managers, terminal multiplexers, remote
editors and vendor agent apps:

- **A project is more than a repository.** Agent managers know one repo and
  its chats. Tabtivity brings back a project's whole desktop: its windows,
  apps, files, layout and agents come forward, the previous project's move
  out of the way. Need two at once? Join them in a *box*.
- **Every agent, side by side.** 30 built-in agent CLIs (Claude, Codex,
  Gemini, Copilot, OpenCode, Cursor, Qwen, Grok, …), your own CLIs and local
  models through Ollama, each installed in one click. One Chat view with
  line-by-line diff comments covers the main CLIs, a conversation can continue
  in another CLI, and agents in one project can message each other.
- **Remote machines and HPC clusters as if local.** A project can run over
  SSH on one or several machines, without mounting anything. Agents, shells
  and SLURM jobs run there, survive dropped connections, while the file tree,
  viewers and Git views work locally.
- **Every agent on your phone, with no vendor server.** Tabtivity Mobile
  shows all your agent and shell tabs on a phone or iPad over your own
  Tailscale network: see who is working or waiting, answer from another room,
  mark up a PDF with the Apple Pencil and send the marks back to the agent.
- **Sandboxed by default.** On Linux and macOS, local agents always run
  inside the *agent fence* with their own home folder: they can write only to
  the project, never to your own CLI config. A missing sandbox blocks the
  launch instead of running unfenced.
- **The work around the code, in the same window.** Viewers and editors for
  PDF, LaTeX (with SyncTeX), Markdown, notebooks, tables, 3D models (STL, OBJ,
  PLY, GLB) and more, plus
  optional mail, calendar, to-do board and print manager. Dictation and
  read-aloud run on your computer.
- **Yours.** Open source (MIT or Apache-2.0), no account, and it checks for
  updates only when you ask.

Tabtivity is a workspace you steer, not an agent scheduler: if you want agents
to plan and run work on their own for days, it can run next to such a tool.

## Get started

1. **Install it** from the [latest release](#download) or
   [build it yourself](#building-from-source).
2. **Add a project**: click **+** in the project bar to create one or import
   a folder you already have.
3. **Pick your agents** in **Settings → Manage CLIs**; installed ones appear
   in every tab's **+** menu.
4. **Go further** when you want: connect a project to an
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
