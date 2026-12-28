---
id: containers-boxes
title: Containers, VMs and project boxes
keywords: [container, docker, sandbox, vm, virtual machine, isolation, trust tier, box, group, meta-project]
related: [projects, remote-projects, agent-clis, server]
---

## Where a project runs (trust tiers)

| Tier | Tabs run | Files | Chosen |
|---|---|---|---|
| This machine | on the host | on the host | default for new and imported projects |
| Docker container | in one closed container per project | stay on the host, mounted at the same path | at creation, or later from the pill |
| Virtual machine | in a QEMU guest over SSH | only inside the guest | at creation only |
| Remote SSH | on another machine | on that machine | see `remote-projects` |

New and imported projects both start on this computer with every agent CLI
allowed; the dialog never picks a virtual machine or a container for you. Under
**Where this project runs** it says which stricter options there are for safety-
or privacy-critical work, shows the pros and cons of the one selected, and
**Compare all options** shows them all.

**On this computer** (default)

- Pros: every agent CLI can be used, with no Docker or VM to set up; your own
  tools and environments work; no image or virtual disk needed.
- Cons: cloud agents send what they read to their provider. On Linux and macOS
  agents run in a sandbox but your own shell tabs do not; on Windows agents are
  not sandboxed and have your full rights.

**Local models only** (a switch in the dialog, not for remote or VM projects)

- Pros: no cloud agent can start; a tab starts only on a model that runs on
  this computer.
- Cons: needs a local model and enough memory, usually weaker or slower; it does
  not wall off your files; the local agent can still use the network: fetch pages,
  push, or be switched to a cloud model. On Linux the project's Agent privacy
  settings can cut the network, but not for a project in a container.

**Docker container**

- Pros: shells and cloud agents reach only this project folder; files stay in
  your project folder.
- Cons: needs Docker, and its image can take several GB of disk; the default
  image has only Claude Code, Codex and Gemini CLI; host tools and virtual
  environments may not work inside; cloud agents still send data to their
  provider; it writes to your real project folder and is not made for hostile
  code.

**Virtual machine**

- Pros: the strongest isolation, no folder shared with this computer; by default
  the network reaches only the agent services.
- Cons: needs QEMU; a disk of up to 32 GB per project, plus the shared base
  image (about 600 MB to download); its own memory and CPU (4 GB and 2 cores by
  default) and a slower start; the project's files exist only inside the VM and
  you copy them out yourself; at most Claude Code, Codex and Gemini CLI come
  preinstalled; cloud agents still send data to their provider.

## Run a project in a Docker container

Needs Docker (Docker Desktop on Windows and macOS). Local projects only.

1. New/Import dialog → **Where this project runs** → **In a Docker
   container**, or later right-click the pill and turn on **Run this project
   in a container**.
2. Every shell and agent tab of the project then runs inside one
   capability-dropped container that can reach this project folder and
   nothing else. Local Model tabs stay on the host.
3. **Container settings…** on the pill holds the image and "What runs in the
   container": everything (default), or agent tabs only — which leaves shells
   and Run/Debug on the host so a `.venv`, conda or pyenv keeps working.
4. A `Dockerfile` or devcontainer in the repo is adopted on first enable; a
   missing image becomes a one-click build tab. For a project built from a
   Dockerfile, the image is built again only when the Dockerfile, an ignore
   file, or a file or folder it copies by name has changed. If it copies the
   whole project (`COPY . .`), press **Rebuild image** in **Container
   settings…** after changes the image needs, such as new dependencies. The new
   image is used the next time the container starts.
5. An image built from the project's Dockerfile can take gigabytes, so it is
   removed when you turn the container off, or archive or delete the project
   (once no tab runs in it any more). Turning it on again builds it again.
   Ready-made images, the default one included, stay.

Turning the container on or off respawns the project's tabs; the pill warns
when a conversation that cannot resume would be lost.

## Run a project inside a VM

The strongest isolation: a real virtual machine with no shared filesystem.
Choose **Inside a virtual machine (strongest isolation)** in the New dialog (or
when cloning a repository). It cannot be switched on later. Each VM project has
its own disk of up to 32 GB, plus the shared base image. If the first boot fails,
the error is shown and the project that never booted is removed with its disk; if
it cannot be removed it appears in your projects so you can delete it. The dialog offers
the missing prerequisites and the base image download (Ubuntu cloud image,
about 600 MB) as one-click terminal tabs. The pill's VM menu boots and shuts
down the guest and sets resources and network access. The VM tier is new and
less tested than the others.

## The Linux agent sandbox

Separate from containers: on Linux every local agent tab runs inside a
bubblewrap sandbox by default, with the project writable and your home folder
hidden. See `agent-clis`.

## Project boxes

A box groups related projects for work across them. A project can be in
several boxes, and a box never takes a project away: dissolving one only ends
the grouping. Each box has a colour, and every surface that names the box wears
it.

**Make one.** Click `+` beside the pills → **New Box**, or the dashed **+ Box**
pill that stands beside the ★ root button until you have a box, or press
Ctrl+K → **New box…**. Type a name (it is pre-filled "Box 1", and must be
non-empty and not used by another box) and press Enter: the box exists and you
are already inside it.

**Fill it.** Drag a project pill onto a box pill (or onto its row in the ▣
list), Alt-drag one pill onto another to box the two, or Ctrl-click several
pills → **Box these…**. The box pill's menu → **Members** and a project pill's
menu → **Boxes** are the same checklist: it stays open while you tick, lists
closed projects too (marked "closed"), scrolls, and gains a filter field past
eight rows. Inside a box, a member pill's menu has a row that removes it, named
after the project and the box.

**Enter and leave.** Click a box pill to enter it: the strip narrows to the
box's projects and takes the box's colour, and the selected pill shows a ✕.
The ✕, **All projects** in the ▣ list, and the first row of the header search
all leave again, back to the project you were on. In the list a ✓ marks the
box you are in and bold marks the box the strip shows. On a narrow window the
pills fold into the logo's list, and its ▾ counts them as **+N ▾**. Ctrl+Shift+PageDown/PageUp
walk home → each box → back to the project you came from. Clicking a coloured
swatch on a project's pill opens that box.

**Inside a box.**
- Tabs run in the box's own scope: a box folder under
  `~/tabtivity/boxes/<name>/` whose `AGENTS.md`/`CLAUDE.md`/`GEMINI.md` link
  each member (Tabtivity edits only the marked block in them).
- A tab opened in a member wears a small dot in that project's colour after its
  label (a square for the whole box). Hover it for the member.
- A plain `+` (and Ctrl+Shift+N, Ctrl+Shift+M, Ctrl+1-9) starts a tab in the
  active tab's project, and the menu header says which. Hover **Agents**,
  **Shell** or **Files** for **Start in…** to choose another project or the
  whole box.
- The side panel has one collapsible section per project; a header click
  toggles only that section. With one open it follows the active tab.
  Each header shows the project's colour dot, a dot when its git state needs
  attention, and its agent count. Which sections you fold is remembered per box.
  The `⋯` on a header offers Files/Git, the file manager, project settings,
  **Open as tab**, **Fold the other projects** and **Open all projects**; the search field above the sections searches every open
  project; drag a header's grip to reorder the projects.
- The box pill's status dots count the agents of the box and of its member
  projects.

**Find and manage.** Focusing the header search lists your boxes (and, inside a
box, **All projects** first); typing a member's name finds its box too.
Ctrl+K has a **Boxes** group, **New box…**, **Show all projects** (inside a
box) and **Add (current project) to (box)**. Right-click a box pill for Open, Rename,
**Edit box…** (the box sheet: name, colour, projects, folder, phone access, and
**Dissolve box…**), Members, **Hide its projects from All projects** (the box's
own row still shows them), **Export box…** (the box, its projects, folder files,
tabs and conversations in one file; see `project-transfer`) or **Dissolve box…**. A popout window that shows a
box carries its name and colour in the title bar. With four or more projects
and no box, a hint points at the **+ Box** pill; the lesson "Group projects
into a box" (Help → Lessons) walks through all of this.

Box tabs run locally and uncontained, even when a member uses a container or
VM; the box sheet warns about that.
