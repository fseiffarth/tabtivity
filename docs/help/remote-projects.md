---
id: remote-projects
title: Remote (SSH) projects, VPN and compute machines
keywords: [remote, ssh, sftp, host, server, cluster, hpc, slurm, vpn, openvpn, extend, machines, worker, tmux, sessions, remote-only, host only, no local copy, keep a local copy, download]
related: [sync, git, containers-boxes, workspace-apps]
---

A project can live on another machine. Tabtivity works with it over SSH and SFTP:
no sshfs, no FUSE mount, nothing to install on the host.

## Create a remote project

1. Click `+` beside the project pills → **New Project** or **Import Project**.
2. Tick **Remote (SSH) project** at the top of the dialog.
3. To keep no copy on this computer, turn **Keep a local copy** off (see
   "Remote-only projects").
4. Enter the SSH address as `user@host` or `host:2222`. Leave the password
   blank to use your SSH key or agent; fill it in for password login.
5. Click **Connect**. A remote file browser appears.
6. Step into the folder you want and click **Use this folder**. New creates a
   subfolder there; Import registers the folder in place.
7. Under **Details**, pick a **Local location**: where the synced local working
   copy (the mirror) will live. The default is under
   `~/tabtivity/projects-ssh/`. A project without a local copy has none.
8. Name the project. New names the host folder after it; edit **Folder name on
   the host** to use another spelling (capitals and spaces are fine, but it must
   be a single name: no `/` or `\`, not `.` or `..`, not starting with `-`).
9. Pick a Git hosting option and click Create/Import.

Passwords are not saved unless you opt in; a saved password goes to the OS
keychain, keyed by host.

## Where things run

- Agent tabs work in the local mirror by default.
- Shells run on the host (`ssh -tt`); file browsing and git go over SFTP/SSH.
- The pill's connection lamp shows the SSH state; click it to reconnect.
- Probes and sync only run while the project is connected, so a dead
  connection never hangs the window.

## Remote-only projects

A remote-only project keeps nothing on this computer: its files, tabs, agents
and git all stay on the host, and Tabtivity is only the cockpit (tabs,
viewers, the agent Chat, notes). Use it when the tree is too big to mirror, or
should not leave the host.

1. In the project dialog tick **Remote (SSH) project**, then turn off **Keep a
   local copy** (it is on by default). The Local location disappears.
2. Connect, browse to the host folder and name the project as usual.
3. **New**: after Create, Tabtivity connects, sets up the new host folder
   (the starter files and `git init`, as chosen in the dialog; nothing already
   there is overwritten), and only then opens the agent tab.
   If that setup fails, the dialog stays open on **Retry host setup**.
   **Import → GitHub/GitLab**: one terminal tab on the host runs `git clone`
   with the host's own git credentials. **Import a folder** registers the host
   folder in place.
4. The pill's hover card shows a **Host only** tag beside SSH. An HPC-tagged
   host gets a warning line in the dialog; **Auto-connect on launch** is
   pre-ticked only when the connect needs no password and no VPN.

Where things run:

- The file panel shows the host's tree only: no Local/Remote switch, no sync
  rows. While disconnected it shows a Connect prompt, nothing cached.
- Every shell, agent, run and build tab runs on the host. The tab badge lists
  the project's machines with no Local row; the `+` menu has no local-model,
  API-key or cloud-session rows. Agents use the host login's own CLI config.
- Search, quick open (Ctrl+Shift+P) and the context-file picker search the host
  while connected (an HPC host asks first).
- Git (commit, push, branches, worktrees, Publish…) runs on the host.
- TeX **Compile** saves, then runs `latexmk` on the host in the background
  (no tab); errors show in the editor as for a local build, and the PDF tab
  opens or reloads when it is done.
- The phone lists the host tabs, starts agents on the host and reads the
  files under ☰ Files, while the desktop is connected.

To bring a file to this computer, right-click it → **Download to…**. That
is also the answer whenever something needs a local file: opening a host file
in an app on this computer, dragging it out of the window, or opening a
SQLite database.

Not offered, because nothing exists locally: Git sync and file sync, workers
with **Sync a copy** (only shared-filesystem workers), Show on disk, Move
project…, Detach SSH host…, Repair scaffold, Open in IDE. Export packs the
files straight from the host (only the settings while disconnected). A VM
project works the same way: it is a remote-only project that Tabtivity boots.

To switch an existing project, right-click its pill while connected: on a
plain remote project **Stop keeping a local copy…** shows what only the
local copy holds (commits or changes the host lacks, unsent file-sync edits,
tabs running on this computer) and is refused until that is empty; the old
folder is kept (moved out of the app's state folder as `<name> (local copy)`
when it lived there), never deleted. If that name is on another drive the
folder is copied there and the original stays where it was, for you to delete
once you have checked the copy. On a remote-only project **Keep a local
copy…** picks a folder and git lockstep fills it from the host. Neither is
offered on a VM project.

A **local** project becomes remote-only with **Make remote only…** on its
pill: it opens Extend to remote with **Keep a local copy** off. After you
pick the host and folder, git lockstep copies the project's committed history
there. Once the host is connected, the Stop keeping a local copy check opens
by itself and repeats while the history is still on its way. Commit or move
everything it lists first. Files git ignores (a `.env`, data folders) are
never copied: the check counts them, and they stay in your old folder, which
is kept where it is. A project without git cannot be made remote-only this
way, because nothing would reach the host on its own.

## Extend a local project to a remote

1. Right-click the local project's pill → **Extend to remote…**.
2. Connect to the host (or pick one under "Your machines").
3. Browse to the parent folder where the host copy should live → **Use this
   folder**, optionally change the **Folder name on the host**, then review
   Local ⇄ Remote and click **Extend to remote**.
4. Your local files are not touched: they become the mirror, and Git sync
   carries commits between the two. See `sync`.

## Hosts behind a VPN

1. In the project dialog tick **Connect via OpenVPN**, pick your `.ovpn`
   config (Tabtivity copies it into its own store) and enter its credentials.
2. Click **Connect VPN** (the system asks for elevation: polkit on Linux, the
   administrator dialog on a Mac), then connect SSH.

The tunnel is machine-wide, not per project: the status bar's OpenVPN button
brings it up or down and can arm "Connect on launch" once saved credentials
make the connect silent. Needs `openvpn` installed, on Linux also polkit.
Without it the dialog warns once a config is picked, and **Install OpenVPN**
installs it in a terminal tab (**Re-check** then clears the warning): on Linux
with your distribution's package manager (also `pkexec`/polkit when missing),
on Windows with winget's official OpenVPN client. On a Mac it
runs `brew install openvpn` in a terminal tab, installing Homebrew first where
it is missing. Homebrew's installer supports only Apple Silicon: on an Intel Mac
without Homebrew the tab says so, names the tool's own official route and
installs nothing (the same for tmux, `gh`, `glab`, MacTeX and QEMU).

If a tunnel is gone after the computer sat idle for a long time, the VPN has an
idle timer. Turn on **Keep connected** for that config in the status bar's OpenVPN
menu and connect again: OpenVPN then ignores the VPN's idle and session timers.
It is off by default because it overrides what the VPN's operator asked for. A
tunnel that ended on its own says when and why on its row in that menu.

The phone's start page shows a **VPN** pill beside the connection lamp while the
desktop has a VPN config: green while the tunnel is up, dim and struck through
while it is down.

A phone that may open the root console can also reconnect it: under **Desktop**
on its start page tap **VPN**. **Connect** brings up a tunnel that is down. On
Linux and macOS it opens a terminal that asks for the computer's password (the
saved VPN login is filled in), so it also needs shells switched on for that
phone; on Windows it connects at once when the VPN login is saved. **Restart**
makes a tunnel that is up but stuck reconnect, without a password. The app must
be open on the desktop, and disconnecting stays there.

## Opening a server a remote tab started

When a program in a remote tab prints a local server's address — JupyterLab,
TensorBoard, Vite, Streamlit, Gradio or any other `http://…:port` — the pane
shows a chip such as "JupyterLab · node042:8888" with **Open**, **Copy link**
and ✕. **Open** asks once, naming both ends, whether to forward that port to
this computer; it listens on this computer's loopback (127.0.0.1) only and
then opens the page in your browser. The chip then reads **→ 127.0.0.1:<port>** with **Stop**. A forward ends when the
tab closes, you press Stop, the host disconnects or Tabtivity quits, and it
never connects a host by itself. Clicking a `localhost` link a remote program
printed (a `localhost` or `127.0.0.1` address) asks the same question. **Forwarded ports** in a machine's panel (the pill's
lamp → **Remote machines…**) lists them, each with **Stop**, and **Forward a
port…** adds one by hand: a port on the host (`8888`) or `host:port` for a node
it can reach (`node042:6006`). Forwarding is not available on Windows yet, and
a link that points into a container or a place Tabtivity cannot reach opens
nothing.

## Compute machines (workers)

A remote project can reach more than one host.

1. Right-click the pill → Runtime → **Remote machines…** (or click a lamp).
2. Add a machine. By default it shares the primary's folder over a shared
   filesystem (an HPC node on a shared home): nothing is copied. Leave
   **Sync a copy** ticked for a standalone box that gets a one-way,
   tracked-files-only copy of your code.
3. For a synced worker, **Sync code now** pushes the latest tracked files and
   **Pull outputs…** brings results back (size-confirmed).
4. New tabs can run on any attached machine.

The status bar's Machines indicator lets you sign in to a host once and drag it
onto any project.

## Long runs that survive (tmux)

Shell tabs — and agent tabs on a remote host — run inside tmux by default, so
a run survives an SSH drop, a laptop sleep or Tabtivity quitting. Closing a tab
only detaches it. The **Sessions** view (☰ toggle in the file panel) lists
live sessions per machine; click one to reattach, × to kill. Local agent tabs
and the root console do not use tmux, and there is no tmux on Windows.

## Agents on a host with a small home quota

An agent CLI on a host installs into the login's home and keeps its sessions
and login there. When that home has little quota, set an **Agent folder** in the
machine's connect dialog (the pill's lamp → the machine): an absolute path on
the host, e.g. on a scratch or project volume. Agent tabs opened afterwards run
with a `HOME` inside it, so the install, the sessions (`.claude`, `.codex`, …)
and the login all land there. Agents on that machine sign in once more; `git`
and `ssh` keep using your own keys and identity. A blank folder goes back to the
home. Shell tabs are not affected.

## HPC clusters (SLURM)

`+` → **HPC pipeline…** is a 6-step wizard: log in, name the project,
allocate a workspace, upload inputs, submit a batch job, and watch it. On a
cluster with `ws_allocate`, the Details step of New project → Remote offers the
same workspace choice: pick one and the project is made in it instead of your
home folder, optionally with `data/` and `results/`. A workspace is deleted
when it expires. On any
remote project with `sbatch`, a file containing `#SBATCH` lines shows a SLURM
bar (Submit job, directive form, interactive session), and the file panel's
Jobs view tracks what you launched. Hosts you tag as HPC get no background
file sync and no polling; Git sync runs when you connect and after each commit
here. On a host with SLURM the wizard suggests the tag; you set it.

A job runs the host's copy. **Submit job** asks first when commits here are not
on the host (**Sync and submit**, **Submit anyway**) and says when changed files
are not committed. A script open from the local side submits its copy on the
host. The wizard writes `job.slurm` to the local copy too; commit it yourself.
