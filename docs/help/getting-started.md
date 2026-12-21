---
id: getting-started
title: Getting started with Tabtivity
keywords: [start, first run, welcome, intro, overview, setup, onboarding, tour, lessons]
related: [projects, tabs-and-panels, agent-clis, settings-and-appearance, keyboard]
---

Tabtivity keeps AI-assisted development in one window: projects in the header,
terminals and AI agent tabs in the middle, a file panel at the edge. This page
is the shortest path from a fresh install to a working agent tab.

## The window at a glance

- **Header** — the ✦ root button, one pill per open project, the `+` for new
  projects and the window controls. The project pills get the whole width.
- **Status bar** — the thin bar at the bottom of the window. On the left, the
  machine state (VPN, machines, CPU/RAM/GPU, the phone link, ending in the ›
  chevron that unfolds the rest). In the middle, the active project's chip: its
  name, its git branch (with ↑ how far it is ahead of and ↓ behind its upstream,
  for a project on this machine) and how many of its agents are working or
  waiting on you. Hover the branch for its state and **Open Git view** (a click
  opens it too); hover the agent counts for the list of those agents and click
  one to jump to its tab (a click on the counts jumps to the first one waiting on
  you). On the right, in three groups: mail, calendar (with your next event of
  the day beside it) and to-do board; the cockpit, inbox, agents, models and
  Tabby; help and the settings gear; then the clock. A count beside an icon is
  grey when it is only news, in the accent colour when something waits on you
  (fresh mail, an overdue to-do, an agent asking) and red only for a real alert
  (a mail check that failed); on a narrow window the counts become dots. Their
  menus open upward. Right-click an icon to pin it or fold it behind the ›
  chevron, or drag it sideways to reorder it. The status bar stays put in
  fullscreen, where the header slides away.
- **Center** — the active project's tabs: agents, shells, file viewers. Drag a
  tab onto a pane edge to split the view.
- **File panel** — push the cursor to the right edge to reveal the project's
  file tree; click the pin to dock it.
- **Root console** (Ctrl+Shift+R) — a terminal that belongs to no project, in
  Tabtivity's root folder (`~/tabtivity/root`). It floats over whatever is open.

## First steps

1. **Create or import a project.** Click `+` beside the project pills and pick
   New Project (a fresh folder with a git repo) or Import Project (register a
   folder you already have). See the `projects` topic.
2. **Install an agent CLI.** Open Settings → Agents → Manage CLIs and click
   Install for Claude, Codex, Gemini or another agent. The install runs in a
   visible terminal tab. See `agent-clis`.
3. **Open an agent tab.** Click `+` on the project's tab bar and pick the agent
   under "Agents & CLIs". The first start asks you to sign in inside the tab.
4. **Optional: add a local model.** Install Ollama and pull a small model to
   run on your own machine. See `local-models`.
5. **Find your files.** Reveal the file panel at the right edge; double-click
   a file to open it in Tabtivity's built-in viewer.

## Learning more inside Tabtivity

- **How to start** — the first-run introduction; reopen it from the Settings
  menu (gear) or Settings → General → Hints & onboarding. Its second page,
  "What do you want to do?", takes several answers (code with AI agents, run
  AI privately, write documents, work on servers, isolate projects, organize
  your day, continue on your phone, or just look around). The answers decide
  which setup pages follow and which lessons the "For you" page suggests;
  picking nothing gives the full tour. The answers are remembered — change
  them any time from the last page's "Change my answers".
- **Take a tour / Advanced tour** — guided highlights of the window; the
  advanced tour covers remote hosts, VPN, containers, VMs and the phone.
- **Lessons** — narrated step-by-step walkthroughs, one per task (add a
  project, add a tab, install an agent, pull a local model, SSH projects, …).
- **Feature Guide** — Settings → General → Feature Guide lists what each part
  of Tabtivity does.
- **F1** — the keyboard shortcut cheat sheet.
- **Ask Tabtivity** — agent tabs can query this help corpus through the
  `tabtivity-help` tools. See `ask-tabtivity`.

## Platforms

Linux (X11 and KDE Wayland) is the primary platform. Other Wayland desktops
work with reduced window management. Windows builds are alpha: no agent
sandbox and no tmux session persistence. macOS builds compile and pass
tests in CI but are not yet exercised on real hardware.
