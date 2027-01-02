//! The sample project of the first run (How to start → What next): a small
//! local project whose files have mistakes to mark up, so a newcomer's first
//! mark needs no document of their own. `start-here.md` comes first because an
//! agent's edit of it shows at once; the PDF beside it needs LaTeX to rebuild.
//!
//! The files are baked into the binary (`assets/sample-project/`). Creation is
//! `create_project`'s own; nothing that exists is ever written over.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::commands::projects::{self, CreateProjectRequest};
use crate::schema::projects::ProjectEntry;
use crate::services::project_registry::read_projects_list;

/// The folder under the projects root, and the project's name.
const SAMPLE_NAME: &str = "first-steps";
/// How many taken names are tried (`first-steps-2`, …) before giving up.
const MAX_TRIES: u32 = 50;
/// The page that opens in Mark up.
const START_FILE: &str = "start-here.md";

const FILES: [(&str, &[u8]); 4] = [
    (START_FILE, include_bytes!("../../assets/sample-project/start-here.md")),
    ("poster.html", include_bytes!("../../assets/sample-project/poster.html")),
    ("letter.tex", include_bytes!("../../assets/sample-project/letter.tex")),
    ("letter.pdf", include_bytes!("../../assets/sample-project/letter.pdf")),
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleProject {
    pub project: ProjectEntry,
    /// The project was made by an earlier call; nothing was written.
    pub existing: bool,
    /// Project-relative file to open in Mark up.
    pub file: &'static str,
}

/// `create_sample_project()` → `{ project, existing, file }`: the sample
/// project, made on the first call and handed back as it is on every later one
/// for as long as it is registered and its start page is there.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn create_sample_project() -> Result<SampleProject, String> {
    app_core::rt::try_blocking("project", create_sample_project_blocking).await
}

fn create_sample_project_blocking() -> Result<SampleProject, String> {
    let root = projects::projects_root();
    if let Some(project) = registered_sample(&root, &read_projects_list()?) {
        return Ok(SampleProject { project, existing: true, file: START_FILE });
    }
    let (name, dir) = free_site(&root)?;
    let request = CreateProjectRequest {
        name,
        directory: dir.to_string_lossy().into_owned(),
        description: None,
        git_type: Some("local".into()),
        git_provider: None,
        skip_scaffold: false,
        remote: None,
        remote_only: false,
        mirror_parent: None,
        vm: None,
    };
    let project = projects::create_project_blocking(request)?;
    write_files(&dir).map_err(|e| e.to_string())?;
    // Committed, so what the agent changes is a readable diff. Without git
    // this does nothing, and Mark up lists the changes before it makes them.
    if dir.join(".git").exists() {
        projects::git_scaffold_commit(&dir);
    }
    Ok(SampleProject { project, existing: false, file: START_FILE })
}

/// The sample an earlier call registered under `root`, if its page is there.
fn registered_sample(root: &Path, list: &[ProjectEntry]) -> Option<ProjectEntry> {
    list.iter()
        .find(|entry| {
            Path::new(&entry.local_file).parent().is_some_and(|dir| {
                dir.parent() == Some(root)
                    && dir.file_name().and_then(|n| n.to_str()).is_some_and(is_sample_name)
                    && dir.join(START_FILE).is_file()
            })
        })
        .cloned()
}

fn is_sample_name(name: &str) -> bool {
    match name.strip_prefix(SAMPLE_NAME) {
        Some("") => true,
        Some(rest) => rest.strip_prefix('-').is_some_and(|n| n.parse::<u32>().is_ok()),
        None => false,
    }
}

/// The first of `first-steps`, `first-steps-2`, … with nothing at its path.
fn free_site(root: &Path) -> Result<(String, PathBuf), String> {
    (1..=MAX_TRIES)
        .map(|n| if n == 1 { SAMPLE_NAME.to_string() } else { format!("{SAMPLE_NAME}-{n}") })
        .map(|name| (name.clone(), root.join(name)))
        // `symlink_metadata`: a dangling link is taken too.
        .find(|(_, dir)| std::fs::symlink_metadata(dir).is_err())
        .ok_or_else(|| format!("no free folder name for the sample project in {}", root.display()))
}

/// Writes the sample's files into the folder `create_project` just made,
/// never over one that is there.
fn write_files(dir: &Path) -> std::io::Result<()> {
    use std::io::Write as _;
    for (name, bytes) in FILES {
        std::fs::OpenOptions::new().write(true).create_new(true).open(dir.join(name))?.write_all(bytes)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(dir: &Path) -> ProjectEntry {
        ProjectEntry {
            id: "p".into(),
            name: "renamed".into(),
            status: "inactive".into(),
            position: 0,
            local_file: dir.join("project.json").to_string_lossy().into_owned(),
            extra: Default::default(),
        }
    }

    #[test]
    fn the_files_are_what_their_names_say() {
        let dir = tempfile::tempdir().unwrap();
        write_files(dir.path()).unwrap();
        for (name, bytes) in FILES {
            assert_eq!(std::fs::read(dir.path().join(name)).unwrap(), bytes, "{name}");
            if name.ends_with(".pdf") {
                assert!(bytes.starts_with(b"%PDF-"));
            } else {
                assert!(std::str::from_utf8(bytes).is_ok(), "{name}");
            }
        }
        assert!(write_files(dir.path()).is_err(), "never written over");
    }

    #[test]
    fn a_taken_name_moves_to_the_next() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(free_site(root.path()).unwrap().0, "first-steps");
        std::fs::create_dir(root.path().join("first-steps")).unwrap();
        std::fs::write(root.path().join("first-steps-2"), b"a file").unwrap();
        assert_eq!(free_site(root.path()).unwrap(), ("first-steps-3".into(), root.path().join("first-steps-3")));
    }

    #[test]
    fn a_registered_sample_is_found_again_only_with_its_page() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("first-steps-2");
        std::fs::create_dir(&dir).unwrap();
        let list = [entry(&root.path().join("other")), entry(&dir)];
        assert!(registered_sample(root.path(), &list).is_none(), "the page is gone");
        std::fs::write(dir.join(START_FILE), b"x").unwrap();
        assert_eq!(registered_sample(root.path(), &list).unwrap().local_file, list[1].local_file);
        assert!(registered_sample(&root.path().join("elsewhere"), &list).is_none());
        for (name, is) in [("first-steps", true), ("first-steps-7", true), ("first-steps-mine", false), ("first-stepsx", false)] {
            assert_eq!(is_sample_name(name), is, "{name}");
        }
    }
}
