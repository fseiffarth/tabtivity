---
id: workspace-apps
title: Print manager, skills library, daily recap, system monitor and browser
keywords: [print, printer, print manager, queue, cups, test page, skills, skills library, skill.md, claude skills, recap, daily recap, usage stats, statistics, tokens, time, system monitor, cpu, gpu, memory, disk usage, agent sessions, delete sessions, network, machines, browser, reader mode, live pages, downloads, global apps]
related: [mail-calendar, settings-and-appearance, remote-projects, pdf-and-markup]
---

Some jobs you would otherwise leave Tabtivity for have a small built-in app.
Most open from the tab bar's `+` menu, as a tab of the current project or as an
overlay over the whole window. Mail, the calendar and the to-do board are in
`mail-calendar`.

## Print manager

`+` → **Print Manager** shows every printer this computer knows, its queue,
and the default. **Pause** / **Resume** a printer, cancel a stuck job, send a
**Test page**, or **Make default**. It uses CUPS on Linux and macOS and the
system's printing on Windows; with no print system installed it just says so.
Printing a PDF itself: see `pdf-and-markup`.

## Skills library

The **Skills Library** (in the Models & agents window, or `+`) browses
`SKILL.md` catalogs from git repositories: **Add source…** with a git URL,
then install a skill with one click — into the current project's
`.claude/skills/`, or into your personal skills, which every project's
Claude tabs see. Skills are for Claude Code.

## Daily recap and usage stats

A private summary of your work, counted on this computer only — nothing is
uploaded. It opens on the first start of each day (covering the last day you
worked), with buttons to continue where you left off. **Settings → Workspace &
apps → Usage stats → Open usage stats** opens it any time, and **Show the recap
at the start of each day** switches the automatic opening off.

Pick a **Period** (Day, Week, Month). It shows time per project, **Agents**
(which agents and models you used, prompts asked, how often agents stopped to
ask), **Work** (shell commands, commits), **Files** (created, changed,
deleted), **Rhythm** (your busiest hours) and **Tokens**: the tokens Claude,
Codex, OpenCode, Gemini CLI and Copilot CLI used, read from their own records in Tabtivity's agent
homes — fresh input, cache writes and reads, output, the share of input served
from the prompt cache, per model. For Claude a second line shows how much
went to subagents (and how much of their input came from cache) and how the
cache writes split between the 1-hour and 5-minute lifetimes. Other CLIs show as "not reported"; there are
no cost figures here. Autocomplete accept and dismiss
counts appear too.

## System monitor

The `+` menu's **Monitoring** group has **System Monitor** (CPU, memory and
GPU, per process), **Disk Usage** and **Network Traffic** — for this computer,
or for a connected remote machine (on a remote project, or from a machine's
row in **Machines**). The header can
also show live CPU, RAM and GPU meters (Settings → System → Resource
monitor).

Disk Usage's start screen in the root console shows your drives and lists
your **Projects** by how much disk their folders take, largest first, with a
bar showing each one's share. Local project folders are measured while the
pane is open and remembered until you press **Measure again**. Click a project
to scan it in detail. A remote project is measured on its host only when you
click it while connected.

Opened inside a project, Disk Usage shows that project only: its folder, and
**Agent sessions** — how much each agent CLI's saved conversations and session
caches take for this project on this computer. **Delete…** next to a CLI
removes its sessions for this project after asking; they can no longer be
resumed. Sign-in, settings, skills and the agent's memory stay. Close the
project's tabs of that CLI first: the button waits while one is open.

Click **Refresh** in the results toolbar to scan the same drive or folder
again. For a remote folder, connect to its host first.

In a scan, right-click a folder or file and choose **Open … here** to start
your default agent in that folder.

## Machines

The status bar's **Machines** indicator lists your SSH machines that belong to no
single project, with their state and a live load bar. Click it for the
Machines view: this machine's meters on top, then one list of every SSH host
your projects use and every machine you added, merged by host name and sorted
by state (Connected, Connecting, Needs attention, Up, Off), then name. Each row
shows its state, address, the projects using it and its load. Connect or
disconnect from the row, click the name to open its system monitor, and use the
**⋯** menu to check it, add it to a project as a worker or as its host, set
**Connect on launch** or the HPC tag, edit or remove it. A filter box and state
chips narrow the list; off machines no project uses fold into one **idle** line.
A row's shell button opens a new shell on that machine (an ssh tab in the root
console). A machine that failed to connect has a **Retry** form with a password
field and **Log in in terminal**, which opens its SSH login in the root console
(for a key passphrase or a challenge code the password field cannot answer) and
reconnects the row once you are in; the system monitor's offline placeholder
connects a machine the same way. See `remote-projects`.

## Browser

Experimental (**In-app browser** in Settings → System → Experimental): `+` →
**Browser** opens a reader-mode tab — text and images, no scripts — with a
start page, downloads, and a chip that warns about disguised addresses.
**Settings → Workspace & apps → Browser** sets the home page, the search
engine and where links open. **Allow live pages** (off by default) opens a real,
script-running page in a separate window with a throwaway profile; a live
page can reach services on this computer, so leave it off unless you need it.
**Open in your browser** is always there.

## Downloads

The file panel can show your download folders: files modified recently, to
drag onto a project folder or copy into the project with →. Click a PDF or a
picture to view it in Tabtivity's own viewer without copying it in; other files
open in the app your system uses for them, after Tabtivity asks. Add folders
under **Settings → Workspace & apps → Downloads**. Tabtivity never changes
another browser's download settings.

## Global apps

**Settings → Workspace & apps → Global Apps** records one command per role
(for example the browser PDF links open in). These stay visible across
project switches.
