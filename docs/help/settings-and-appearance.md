---
id: settings-and-appearance
title: Settings, themes, performance and updates
keywords: [settings, preferences, theme, dark, light, colors, customize, language, zoom, clock, fast mode, energy saver, battery, unload tabs, memory, scrollback, resource monitor, cpu, gpu, experimental, debug, webgl, gpu compositing, updates, update, version, tour, lessons, hints, untested]
related: [getting-started, keyboard, troubleshooting, files-and-viewers, lantern]
---

Open Settings with the gear in the status bar at the bottom of the window. The left column groups the
pages: **General**, **Workspace & apps**, **Agents**, **Remote & mobile** and
**System**; **Search settings…** at the top finds any setting by name, and
each result has a copy-link icon that copies a link straight to that setting
(see `settings-links`). The gear reopens Settings on the page you last viewed,
also after a restart; a link or a menu entry that names a page opens that one.

## Where things are

| Group | Pages |
|---|---|
| General | General (language), Appearance & layout (theme, interface, zoom, windows), Clock, Hints & onboarding, Keyboard Shortcuts, Updates, Feature Guide |
| Workspace & apps | Global Apps, File Type Apps, Downloads, Browser, Mail, Calendar, Usage stats, Archived Projects, Repair Project Scaffold |
| Agents | Manage CLIs, Ollama Models, PDF markup, Root console and MCPs, Tabby (the chat assistant), Voice |
| Remote & mobile | Remote features, Git Hosting, Remote Connections, VPN Auto-Connect, Virtual machines, Mobile |
| System | Power & performance, Resource monitor, Experimental |

## Theme and colours

**Settings → Appearance & layout → Theme**: System (follow OS), Fancy Dark, Soft Dark,
Plain Dark, Plain Light, Fancy Light or Light Lavender. **Theme colors →
Customize…** opens the theme customizer in its own window: recolour any
colour of the interface and the corner style; your changes apply on top of
every theme until you **Reset all**. **Saved themes** keeps named looks (base
theme, accent, colours and corners) to **Load** later.

**Settings → Appearance & layout → Interface** switches between **Lantern** (the
default: lamps for agents, a row of what waits on you and a timeline strip;
see `lantern`) and **Classic**, the look from before Lantern.

## Language, zoom and clock

- **Language**: English, Deutsch, Español, Français or Italiano. Text not yet
  translated shows in English.
- **Appearance & layout → Window zoom** scales the whole interface. Each detached window
  is listed under it and follows the main window ("Same as main window")
  unless you give it a zoom of its own; Ctrl 0 in a detached window clears
  that. The minimum subwindow width and height decide when a split gets too
  small.
- **Clock**: seconds, and a 24-hour clock (unset, it follows your system).

## Power & performance

- **Energy saver** (Off, On battery, Always) slows background timers and
  pauses idle animation.
- **Fast mode** turns off extras that cost work: folder sizes in the file
  tree, the git dots on project pills, hover cards, the CPU/RAM readout, the
  Python ▶ check, the periodic re-check of remote files and animations.
  Nothing is lost; the extras are simply not shown. Use it on a slow disk, a
  busy machine or a thin network link. It combines with Energy saver.
- **Unload hidden tabs after** a number of minutes frees the memory of tabs
  you have not looked at. They reload where you left off; terminals and agents
  keep running, and tabs with unsaved work, a running build or playing media
  stay loaded.
- **Stop agent tabs beyond**, **Stop agent tabs unused for** and **Stop agent
  tabs while free memory is under** end the process of an idle agent tab
  (default: more than 30 running, 2 hours unused, under 4 GiB free) while
  keeping the tab. On macOS, where little free memory is normal, the memory
  limit acts only while the system also reports memory pressure. Its label
  dims with a pause mark; showing it resumes its conversation, and so does a
  scheduled prompt or opening it on the phone.
  Tabs at work, asking a question or on screen are never stopped, nor tabs
  with a timer of the agent's own pending, nor tabs of CLIs that cannot
  resume their own conversation. After a restart only the
  most recently used come back running, up to the first limit. Set any of the
  three to Off.
- **Shell scrollback** sets how many lines each shell keeps (agent tabs keep a
  fixed amount).
- **What open tabs hold** estimates each tab's memory, largest first; **Show**
  jumps to one.

**Resource monitor** chooses whether the status bar shows CPU, RAM and GPU use
(all three are off until you switch them on), and can collapse the hidden
icons on both sides of the status bar.

## Experimental

**Settings → System → Experimental** holds features still in progress; each
stays off until you tick it: **Per-turn checkpoints**, **In-app browser**,
**Deck presenter**, **Python Run/Debug in the code viewer**, **GitHub Copilot
autocomplete**, **Hands-free voice in the Chat**, **Markdown link graph**,
**Project file remarks**, **Claude token counts from trace spans** (see
`claude-code`), **Other local runtimes** (llama.cpp, LM Studio and others beside
Ollama, see `local-models`), **WebGL terminal renderer** (faster terminals; turn
off on flicker or missing text; not on Windows, where it is always on) and
**GPU compositing** (smoother scrolling after a restart; turn off on
flicker or crashes). On Windows, **Windows session host** keeps agent tabs
running in a background host, so they survive closing the window and a paired
phone can attach to them; it needs **Persistent local sessions** (Settings →
General) and, turned off, asks first and ends the agents running in it. **Debug mode** only adds developer actions to project
settings. The **Mail client** switch is on the **Mail** page.

## Updates

**Settings → General → Updates → Check now** looks for a newer release on
GitHub. Once a day Tabtivity also looks up its latest release number on its
own (the same switch as the CLIs', **Manage CLIs → Check for new releases
daily**; off, only Check now asks). When a newer one is out, a card in the
window's bottom-left corner says **Tabtivity X is out**: **Update…** opens this
page, **×** hides that release until a newer one comes. Nothing is downloaded
or installed until you click here.
**Download**, then **Install**; your tabs stay open and you restart when it
suits you. A finished download survives a restart: Tabtivity checks it again
against the release's signed checksum and offers **Install** without
downloading twice (a newer release, or running the new build, retires it). On
Windows the installer asks for administrator consent. On macOS **Install**
opens the disk image: quit Tabtivity first, drag it into Applications, then open
it again. A copy installed from the `.deb` downloads the new `.deb`, and
**Install** opens a terminal tab that installs it with `sudo apt` (enter your
password there, then restart Tabtivity). A build of your own downloads the
AppImage and leaves installing it to you. Once the new version runs, the
downloaded file goes, and with an AppImage the previous version too. The page
also lists
anything still found under Tabtivity's old name (Eldrun).

## Learning Tabtivity

**Hints & onboarding** has **How to start...**, the guided **tour** and about
thirty **Lessons** that walk you through real tasks in the real interface
(adding a project, arranging tabs, the PDF and YAML viewers, TeX, printing,
the calendar, mail, local models, boxes, containers, SSH projects, Mobile and
more). **Show contextual hints** and **Reset hints** control the small tips.
Each tip has **Turn off hints** (this switch turns them on again), **Skip**
(closes it for now, its chance unchanged) and **Read**:
every Read halves that tip's chance of showing again, until **Reset hints**
brings them all back. Tips take turns: whichever way you close one, the next
one comes up, and it returns only after the others had theirs. On the phone the
same buttons sit on each tip card, and **This device → Tips** turns tips on
again or resets them.
**Feature Guide** is a glossary of the interface.

New features that have not been checked by hand yet wear an **untested** pill;
**Show untested tags** in General hides them.

## Where settings are stored

Tabtivity's own settings are in `settings.json` in its state folder (see
`troubleshooting`). Tabtivity never changes another app's settings.
