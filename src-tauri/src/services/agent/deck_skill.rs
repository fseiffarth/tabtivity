//! The deck skill: how an agent tab works on a deck (`*.tabdeck.json`, older
//! `*.eldeck.json`) — find it, read the format, put the change in the `.tex`
//! or the deck, edit it as a patch, check it, report. The format itself stays
//! in the user help (`docs/help/latex-and-presenter.md`, its two deck-file
//! sections), read through the help tool: the skill names those sections and
//! a test holds the names to the help index, so the reference has one home.
//!
//! Written beside the send skill (`agent_hint`) into the same CLI skill
//! folders of each agent home at spawn, and only while the `deck_presenter`
//! experiment is on: a switched-off experiment costs no agent a skill
//! description, and turning it off takes the skill back out at the next spawn.
//! The MCP that would let an agent check and render a deck is planned in
//! `docs/tabdeck_agent_mcp_plan.md`. AppHandle-free.

use std::path::Path;

use crate::services::agent_hint::{write_if_changed, SKILL_DIRS};
use crate::services::home_io::{HomeDir, HomeFile};

/// The skill's folder and `name`, which is also Claude's slash command.
pub const SKILL_NAME: &str = concat!(crate::app_slug!(), "-deck");

/// The help topic and the sections of it the skill sends the agent to.
pub const HELP_TOPIC: &str = "latex-and-presenter";
pub const HELP_NOTES: &str = "Writing speaker notes into the deck file";
pub const HELP_ANIMATIONS: &str = "Animations in the deck file";

/// The skill's `SKILL.md`: `name` and `description` only, as the send skill
/// (`agent_hint::skill_md` says why).
pub fn skill_md() -> String {
    let cmd = SKILL_NAME;
    let app = crate::app_name!();
    let slug = crate::app_slug!();
    let (topic, notes, animations) = (HELP_TOPIC, HELP_NOTES, HELP_ANIMATIONS);
    format!(
        r#"---
name: {cmd}
description: Work on a slide deck file (`*.tabdeck.json`, older `*.eldeck.json`) that presents a PDF: speaker notes, build steps, transitions, text boxes, shapes, arrows, images or GIFs on its slides. Use when the user asks to write notes for, animate, annotate or change a deck or a presentation that has such a file beside its PDF.
---

# Work on a deck

A deck is `<name>.tabdeck.json` (older: `<name>.eldeck.json`) beside the PDF it presents (its `base`). Each entry of `slides` shows one PDF page (`anchor.page`, 1-based) with its own layers (`objects`), speaker `notes`, a `transition` and optionally a GIF `after` it. {app} draws the layers over the page; the PDF itself stays as it is.

Invoked with arguments (`/{cmd} add notes to slides 3-5`), that is the task.

## 1. Find the deck

- Search the project for `*.tabdeck.json` and `*.eldeck.json`. Several: take the one the user names, else ask.
- No deck yet: {app} creates it. Ask the user to open the PDF and press **Present** in its toolbar (one slide per page), or **New Presentation** in the file panel for a new LaTeX talk; carry on once the file is there.
- Fewer slides than the PDF has pages: the deck was not opened since the PDF grew. Ask the user to open it once; that adds one slide per page.

## 2. Read the format for the task

The reference is {app}'s help, topic `{topic}`. Before your first edit, read the section the task needs:

| Task | Section |
|---|---|
| Speaker notes | {notes} |
| Build steps, transitions, text, shapes, arrows, images, icons, GIFs, `after`, `skip`, GIFs from a PowerPoint | {animations} |

Read it with `{slug}_help_read` (`topic_id` `{topic}`, `section` the name above). When that tool is not among yours: `{slug}-mcp call help {slug}_help_read '{{"topic_id":"{topic}","section":"{animations}"}}'`.

## 3. Put the change where it belongs

- The slide's own content (a proof that unfolds, a figure that grows, a typo) lives in the `.tex`: Beamer overlays there, then recompile. Each overlay page is one more slide.
- Something on top of the page (a caption, an arrow, a highlight box, a GIF) is an object on that slide in the deck.
- Words for the speaker are `notes`. With `\note{{…}}` lines in the source, the user can press **Import notes from LaTeX** in the deck's **Notes** mode instead.

## 4. Edit as a patch

- Change only the keys the task names. Every other key and value, and the order of the slides, stays exactly as it is, above all `id` and `anchor` (`anchor.frame`, `anchor.line` and `anchor.print` are {app}'s).
- Find a slide by its `anchor.page`. Two slides on the page you need: ask which.
- New ids are readable and unique across the whole file (`o-caption-3`).
- Keep the file two-space indented JSON.

## 5. Place objects by looking at the page

Geometry is in fractions of the page, origin top-left, `y` downward. To put something next to what the page shows, render that page outside the project and measure it: `pdftoppm -png -r 50 -f N -l N talk.pdf <scratch>/page`, then `x = left_px / width_px`, `y = top_px / height_px`. With no way to render, ask the user where it goes.

## 6. Check

A deck that does not parse does not open, and an object it cannot read is dropped on load. After every edit run:

```
python3 - talk.tabdeck.json <<'EOF'
import json, sys
from collections import Counter
deck = json.load(open(sys.argv[1], encoding="utf-8"))
ids = Counter()
for s in deck["slides"]:
    ids[s.get("id")] += 1
    if s.get("after"):
        ids[s["after"].get("id")] += 1
    steps = set()
    for o in s.get("objects", []):
        ids[o.get("id")] += 1
        steps.add((o.get("build") or dict()).get("step", 0))
    steps.discard(0)
    if sorted(steps) != list(range(1, len(steps) + 1)):
        print("slide", s.get("id"), "page", s.get("anchor", dict()).get("page"), "skips a build step:", sorted(steps))
print("repeated ids:", [i for i, n in ids.items() if i and n > 1] or "none")
EOF
```

Without `python3`, check the same with any JSON tool: it parses, ids repeat nowhere, each slide's build steps run 1, 2, 3 … without a gap.

## 7. Report

- An open deck picks the file up within seconds. If the user has unsaved edits in it, it keeps theirs and asks before reloading.
- Point the user to **Play** in the deck's **Animate** mode to see builds and transitions as the talk shows them.
- Say what you checked: the file, and the layout only if you rendered the page.
"#
    )
}

/// Bring the deck skill in one agent home in line with the experiment: written
/// into each of [`SKILL_DIRS`] when `on` (a copy the agent edited is put
/// back), removed from each when off. Best effort per folder, logged; a linked
/// config dir is skipped, as for the send skill.
pub fn sync_in_home(home: &Path, on: bool) {
    if !on {
        for dir in SKILL_DIRS {
            let Some(skills) = HomeDir::open_existing(home, dir) else { continue };
            match skills.remove_tree(SKILL_NAME) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => eprintln!("deck_skill: remove {dir}/{SKILL_NAME} in {}: {e}", home.display()),
            }
        }
        return;
    }
    let body = skill_md();
    for dir in SKILL_DIRS {
        let rel = format!("{dir}/{SKILL_NAME}/SKILL.md");
        match HomeFile::open(home, &rel) {
            Some(file) => {
                if let Err(e) = write_if_changed(&file, body.as_bytes()) {
                    eprintln!("deck_skill: {rel} in {}: {e}", home.display());
                }
            }
            None => eprintln!("deck_skill: {rel} in {} is not a plain path; skipped", home.display()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_skill_has_only_name_and_description() {
        let md = skill_md();
        let front = md.strip_prefix("---\n").unwrap().split("\n---\n").next().unwrap();
        let keys: Vec<&str> = front.lines().map(|l| l.split(':').next().unwrap()).collect();
        assert_eq!(keys, ["name", "description"]);
        assert!(front.contains(&format!("name: {SKILL_NAME}\n")));
        assert!(SKILL_NAME.len() <= 64 && SKILL_NAME.chars().all(|c| c.is_ascii_lowercase() || c == '-'));
        let description = front.lines().nth(1).unwrap().strip_prefix("description: ").unwrap();
        assert!(description.len() <= 1024);
    }

    /// The skill holds no copy of the format: it names help sections, so
    /// those must stay whole sections the help tool can read, uncut.
    #[test]
    fn every_help_section_the_skill_names_reads_whole() {
        let md = skill_md();
        for section in [HELP_NOTES, HELP_ANIMATIONS] {
            assert!(md.contains(section), "{section}");
            let read = crate::services::help_mcp::index().read(HELP_TOPIC, Some(section)).unwrap();
            assert!(!read.truncated, "{section} is past the help tool's section cap");
        }
    }

    #[test]
    fn on_writes_every_skill_dir_and_puts_an_edited_copy_back_off_removes_it() {
        let tmp = tempfile::tempdir().unwrap();
        let at = |dir: &str| tmp.path().join(dir).join(SKILL_NAME).join("SKILL.md");
        sync_in_home(tmp.path(), true);
        for dir in SKILL_DIRS {
            assert_eq!(std::fs::read_to_string(at(dir)).unwrap(), skill_md(), "{dir}");
        }
        std::fs::write(at(SKILL_DIRS[0]), "an agent's edit").unwrap();
        sync_in_home(tmp.path(), true);
        assert_eq!(std::fs::read_to_string(at(SKILL_DIRS[0])).unwrap(), skill_md());

        // Off: the deck skill goes, a neighbour in the same folder stays.
        let neighbour = tmp.path().join(SKILL_DIRS[0]).join("mine").join("SKILL.md");
        std::fs::create_dir_all(neighbour.parent().unwrap()).unwrap();
        std::fs::write(&neighbour, "the user's").unwrap();
        sync_in_home(tmp.path(), false);
        for dir in SKILL_DIRS {
            assert!(!tmp.path().join(dir).join(SKILL_NAME).exists(), "{dir}");
        }
        assert!(neighbour.is_file());
        // Off in a home that never had it creates nothing.
        let empty = tempfile::tempdir().unwrap();
        sync_in_home(empty.path(), false);
        assert!(std::fs::read_dir(empty.path()).unwrap().next().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_config_dir_is_left_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let outside = tmp.path().join("outside");
        std::fs::create_dir_all(outside.join("skills").join(SKILL_NAME)).unwrap();
        std::fs::write(outside.join("skills").join(SKILL_NAME).join("SKILL.md"), "theirs").unwrap();
        let home = tmp.path().join("home");
        std::fs::create_dir_all(&home).unwrap();
        std::os::unix::fs::symlink(&outside, home.join(".claude")).unwrap();
        sync_in_home(&home, true);
        sync_in_home(&home, false);
        assert_eq!(std::fs::read_to_string(outside.join("skills").join(SKILL_NAME).join("SKILL.md")).unwrap(), "theirs");
        sync_in_home(&home, true);
        assert!(home.join(".codex/skills").join(SKILL_NAME).join("SKILL.md").is_file());
    }
}
