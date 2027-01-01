---
id: projects
title: Projects
keywords: [project, create, new, import, folder, clone, github, gitlab, fork, scaffold, pill, workspace, publish, tag, tags, label, filter, group, categories]
related: [project-desktop, project-transfer, git, remote-projects, containers-boxes]
---

A project is a folder Tabtivity manages as one workspace: its own pill in the
header, its own tabs and layout, its own file tree and git view. Switching
pills swaps all of that at once.

## Create a new project

1. Click the `+` just right of the last project pill in the header.
2. Pick **New Project**.
3. Enter a name (the only required field). It becomes the folder name,
   lowercased with spaces turned into hyphens.
4. Optional: a description, and **Git hosting** — no git, a local repo only,
   or push to GitHub/GitLab as private or public.
5. Optional: **Where this project runs** — on this machine (default), inside a
   Docker container, or inside a virtual machine. See `containers-boxes`.
   Also optional: **Local models only** — no cloud model reads the project (see
   `local-models`); it needs a project on this computer or in a Docker container.
6. Click **Create**. Tabtivity creates `~/tabtivity/projects/<name>/` (the Location
   picker changes it), writes starter files, initializes git and makes a
   first commit. Tick "Skip scaffolding" to start empty. The dialog shows each
step (cloning, creating, container, workspace, host setup, …) and ticks it off
as it finishes.

Starter files are `AGENTS.md` (the canonical agent instructions, with
Boundaries and Verify sections to fill in), `README.md` and, for a git project,
a `.gitignore` (a folder that holds `.tex` files also gets the LaTeX build
files). No `CLAUDE.md`, `GEMINI.md` or `.claude/settings.json` is written: the
agent CLIs in Tabtivity read `AGENTS.md` directly. `PROJECT.md`, `TODO.md`,
`ROADMAP.md`, `STATUS.md` and `DOCUMENTATION.md` are made one at a time from
the file tree's **Project docs** group (see `files-and-viewers`). Existing files
are never overwritten, and a project that already has the older stubs keeps
them.

## Import an existing folder or repository

1. Click `+` → **Import Project** (or **Import from GitHub/GitLab**).
2. **Import from**: a folder on this machine, a repository to clone, or a
   repository to fork into your account and then clone. Forking uses the
   provider's CLI (`gh` or `glab`) and its login.
3. For a folder, **Import mode**: keep it where it is, or copy/move it into
   Tabtivity's projects folder. Tabtivity does not modify the folder's contents; it
   only adds missing starter files.
4. Check **Where this project runs**. For imported code Tabtivity recommends the
   strictest tier this machine supports — a virtual machine for a cloned
   repository when the VM prerequisites are present, otherwise a Docker
   container when Docker is available, otherwise this machine — so build
   scripts and agent instructions you have not read yet stay contained. You
   can pick another tier.
5. Confirm. The project's pill appears in the header.

Private repositories clone with the access token from Settings → Remote &
mobile → Git Hosting, or with your SSH keys when you use a `git@…` URL.

## Remote and HPC projects

Tick **Remote (SSH) project** at the top of the New or Import dialog to keep
the project on another machine. **HPC pipeline…** in the same `+` menu is a
guided SLURM wizard. See `remote-projects`.

## Working with pills

- Click a pill to switch to that project; drag pills to reorder them. The
  project you are in stands out on a raised pill with its folder in the accent
  colour. Long names fade out at the pill's edge; hover for the whole name.
- The dot on a pill's folder is its git state: grey for uncommitted changes,
  green for commits not pushed yet, red when the repository is broken, a hollow
  ring when nobody could read it (the host is down). No dot: nothing pending.
- When the pills don't all fit, the rest fold into a **+N** pill at the end of
  the row (the project you are in never folds). An amber dot on it means an
  agent is waiting in one of them; click it for the list, waiting projects
  first, and pick one to open it.
- Hover a pill for its path, status and today's active time, and for what
  is not drawn on the pill: its tags, a phone looking into it, whether its VM
  is running, and **Local models only**.
- Small dots under a pill show its busy tabs, one each (up to six). A hollow
  ring is still working (an agent's ring fills and empties; a shell command's
  holds still); a solid dot has stopped: amber is waiting for you, green
  finished, red interrupted. Hover a dot for that tab's own hover card (turn
  state, how long, model, last prompt, subagents at work); click it to jump to
  the tab.
- Right-click a pill for project actions: container settings, remote
  machines, **Extend to remote…**, **Publish to GitHub / GitLab…**, **Export
  project…** and more.
- The × on a pill closes the project (it stays registered). It is always on
  the current pill and shows on the others when you hover them. The
  magnifier right of the `+` opens the search box, which finds projects that
  are not open.
- Right-click a pill → **Hide from All projects** keeps an open project off
  the All projects row; it stays open, in its boxes and in search, and shows
  while it is the project you are in. A box pill's **Hide its projects from
  All projects** does the same for every member. The **N hidden** entry in
  the logo's ▾ list unfolds them: click a name to open it, the eye to show it
  again.
- **Hide mode** keeps only the project you are in on the All projects row:
  tick **Show only the current project** in the logo's ▾ list, or right-click
  a pill → **Hide other projects** (that pill's project stays), or pick the
  command palette row of the same name. The row follows you as you switch
  projects; the others stay open and wait under **N hidden** → **Hidden by
  hide mode**. The box pills leave the row too (only the box you are in keeps
  its pill; the ▾ counts the rest). While it is on, an eye stands beside the
  logo's ▾: click it, untick the box, or pick **Show other projects** to bring
  everything back. A box's own row ignores hide mode. Hide mode also keeps
  private things off the screen while you present: the row of waiting cards
  under the header shows only the current project's agents and no alerts,
  and the mail, calendar, to-do and inbox buttons drop their counts (the
  calendar also its next appointment). Their lists no longer open when the
  pointer passes over them: the bell and the inbox open theirs on a click,
  and the mail, calendar and to-do buttons open their app.
- Drop one pill on another (Alt-drag) to group them into a box. See
  `containers-boxes`.

## Deleting a project

Right-click a project's pill → **Delete project…**. The dialog shows how much
disk space the project takes on this computer.

- **Delete to archive** moves it to the archive. You can restore it, or delete
  it later, under Settings → Archived projects. The files are still there, so
  this frees no disk space.
- Tick **Delete for good now and free the space** to skip the archive. The
  dialog lists the folders that go and asks for the project's name. The files,
  the agents' conversations and the project's history are gone; this cannot be
  undone.

A VM project's disk is deleted with it: push or copy out what you want to keep
first. The files on a remote host are never touched; only the local copy goes,
and the dialog says when that copy holds commits the host does not have. A
folder that also holds another project can only go to the archive.

## Tags

A tag is a free label on a project (`work`, `thesis`, `client x`); a project
can carry several, and each tag has its own colour.

- **Tag a project**: right-click its pill → **Tags…**, then click a tag that
  other projects use or type a new one and press Enter. New project and
  Import have the same **Tags** field. A pill's hover card lists its tags;
  the first tag also colours the project in the project cloud.
- **Show only one tag's projects**: type the tag in the search box and pick
  its **#tag** row (or **Show only** in **Manage tags…**). The project bar then
  lists only the projects carrying it, closed ones too, tinted in the tag's
  colour; the **#tag** pill beside the box pills clears it with its ✕. Inside
  a box it narrows the box's projects. The filter is a view, not a place: it
  switches nothing, and it is gone after a restart.
- **Find by tag**: the search also matches tags and shows them beside each
  project. Start the query with `#` to search tags only; a bare `#` lists
  every tag.
- **Rename, merge or delete a tag everywhere**: **Manage tags…** (the Tags
  dialog, or the **#tag** pill's **⋯**). Renaming a tag to the name of another
  merges the two. Deleting a tag takes it off every project and leaves the
  projects alone.
- **Export by tag**: **Export Projects…** has a row of tag chips: a click
  ticks every project with that tag, a second click unticks them. The
  **#tag** pill's **⋯** → **Export projects tagged …** opens the dialog with
  them ticked. Tags travel inside the exported projects.
- **On the phone**: Home shows the same dots and a row of tag chips under
  **Projects**, and its search finds projects by tag (see `mobile`).

Tags are stored in the project index (`projects.json`, the `categories`
field), so they stay on this computer unless a project is exported.

## What is saved per project

- **In the project folder**: `project.json` (name, tasks, file-hiding rules)
  and the starter files. Everything inside a project folder is treated as
  untrusted: tab state and apps are never read from it.
- **In Tabtivity's state directory**: the project index (`projects.json`) and the
  tab layout (`sessions/<id>/terminals.json`).
- **Tabs after a restart**: shell and file tabs come back. Agent tabs come back
  when their CLI can resume (see `agent-clis`).

## Publish to GitHub or GitLab later

1. Right-click the pill → **Publish to GitHub / GitLab…**.
2. Choose the provider and public or private.
3. Tabtivity runs `gh` or `glab` to create the repository and push. The chosen
   CLI must be installed and signed in, or a token must be saved under
   Settings → Git Hosting.

## Tasks

Right-click an agent tab to set, complete or clear its task. Tasks are stored
in the project's `project.json` and can seed a new agent's prompt.
