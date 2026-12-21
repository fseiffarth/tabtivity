---
id: project-transfer
title: Move, export, archive and repair projects
keywords: [export, import, move, several projects, multiple projects, export projects, project set, another computer, transfer, bundle, tabtivityproj, backup, archive, delete, restore, archived projects, close project, rename folder, move folder, move project, relocate, another drive, repair scaffold, scaffold, remove git, migrate]
related: [projects, remote-projects, containers-boxes]
---

How to carry a project to another computer, put it away without losing it,
and repair what Tabtivity set up in it.

## Carry a project to another computer

1. On the project pill's menu, **Export project…** writes one file
   (`.tabtivityproj`) holding the project. Choose what goes in:
   - **Project files** (for a remote project: from one of its two copies;
     nothing on the host is changed),
   - **Git history** — leave it out if the other computer will clone from the
     remote instead,
   - **Skip rebuildable folders** — `node_modules`, `.venv`, `target` and build
     caches, which the other computer rebuilds,
   - **Open tabs**, re-pointed to the new folder on import.

   Always carried: name, description, tags, git and remote settings,
   container setup, interpreter and time history. **Never carried**: saved
   passwords and access tokens (they stay in this computer's keyring) and sync
   state tied to this machine.
2. Copy the file to the other computer.
3. There: `+` in the project bar → **Import Project File**, choose the file,
   then the name and the folder to import into. Optionally **Restore tabs**,
   **Restore time tracking** and **Join the same boxes**. A tab whose command
   the other Tabtivity does not know comes back as a plain shell.

A VM project cannot be exported (its files live on the VM's own disk); copy
them out into a plain project first.

## Carry several projects at once

`+` in the project bar → **Export Projects…** writes one file holding several
projects. Tick the projects (or **Select all**, or a tag chip to tick every
project with that tag); each is measured as you tick it, and the dialog shows
the total. The switches (project files, git history,
rebuildable folders, open tabs, agent conversations) apply to every ticked
project. A remote project without a local copy brings its files from the host
only while it is connected. To leave a single rebuildable folder in, or to pack
a mirrored remote project from its host, export that project on its own.

On the other computer, **Import Project File** opens this file too: tick the
projects to import, choose where local projects land (and, for remote ones,
their working copies), and import. Each project is imported on its own; if one
fails, the dialog names it and the others still arrive.

## Carry a whole box

Right-click a box pill (or its **⋯**) → **Export box…** opens the same dialog
with the box's projects ticked and an extra section for the box itself: its
folder's files, its open tabs and its agent conversations, each greyed while
the switch that carries it (project files, open tabs, agent conversations) is
off. Project links and the generated block in the box's agent docs are not
carried; the import rebuilds them. Unticked projects are left out of the box.

On the other computer, **Import Project File** shows a ticked row **Create box
"X" with these projects**. The box is made after its projects landed, in the
same order, with its colour, relations, folder files, tabs and (if switched on)
conversations. Untick the row to import the projects only. If a box with that
name already exists there, the projects join it and the file's folder, tabs and
conversations are not applied to it. A file from an older version still
imports its projects; it just cannot make the box.

## Import an existing folder instead

To register a folder that is already on this computer (keep it in place, copy
or move it), or clone from GitHub or GitLab, use `+` → **Import Project** or
**Import from GitHub/GitLab**. See `projects`.

## Close, archive or delete a project

- **Close project** (pill menu) takes its pill out of the project bar; its
  folder, tabs and settings stay, and it comes back from the project search.
- **Delete to archive** disconnects the project and moves it into Tabtivity's
  archive. On a remote project, the files on the host are not touched.
- **Settings → Workspace & apps → Archived Projects** lists archived projects:
  **Restore**, or **Delete permanently…** (type the name to confirm). **Clear
  archive…** deletes them all after you type "delete".
- After 30 days in the archive, a popup lists the project and asks whether to
  delete it. Nothing is deleted before you press **Delete**; untick a project to
  keep it another 30 days, press **Ask again in 30 days** to keep them all that
  long, or **Not now** to be asked again at the next start or after a day.

## Move or rename a project's folder

To move a project to another place on this computer, right-click its pill
and choose **Move project…**. Browse to the folder it should go into (**New
folder** makes one there), keep or change the folder's name, press **Move
here**, and confirm the old and new paths. To rename the folder where it is,
use **Rename…** and turn on **Also rename the project folder**.

Either way, an open project is closed for the move (running terminals and
agents stop) and reopened from the new folder with its tabs. A box holding the
project whose tabs work in its folder is closed and reopened the same way.
Settings, the saved tab layouts, git worktrees and box folders follow, and
agent conversations resume from the new folder, those started in a box too. A move onto another drive copies the
folder and removes the old one only once the copy is complete. Nothing is ever
overwritten: a destination that already holds a file or folder of that name is
refused, and so is a folder inside the project itself.

On a remote project, **Move project…** moves its local copy instead; the files
on the host stay where they are. To take a project to another computer, use
**Export project…** (above).

## Repair the scaffold

New projects get `AGENTS.md`, `README.md` and, for a git project, a
`.gitignore`. **Repair scaffold files** on the pill menu (or
**Settings → Workspace & apps → Repair Project Scaffold** for several
projects) fills in any that are missing. It never overwrites what you or an
agent wrote; the one exception is an `AGENTS.md` that is empty or still an
earlier Tabtivity template, which it upgrades to the current text.

## Remove git and history

**Remove git & history…** on the pill menu deletes the project's `.git` folder
and with it all version history. It cannot be undone.
