//! Gaps 128 and 129: what a TeX source names is read only when it is a regular
//! file of a sane size inside the document's folders.

use super::*;
use crate::schema::projects::ProjectEntry;

/// A project folder with `main.tex` inside it, and a folder outside it.
struct Fixture {
    _tmp: tempfile::TempDir,
    project: PathBuf,
    outside: PathBuf,
}

fn fixture() -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    let base = canonical(tmp.path()).unwrap();
    let project = base.join("project");
    let outside = base.join("outside");
    fs::create_dir_all(project.join("chapters")).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(project.join("main.tex"), "\\input{chapters/one}\n").unwrap();
    Fixture { _tmp: tmp, project, outside }
}

fn roots_of(f: &Fixture, source: &Path) -> SourceRoots {
    let entry: ProjectEntry = serde_json::from_value(serde_json::json!({
        "id": "p", "name": "p", "directory": f.project, "status": "current", "position": 0,
        "local_file": f.project.join("project.json"),
    }))
    .unwrap();
    SourceRoots::compute(source, &vec![entry], &Vec::new(), &f.outside.join("root-work"))
}

#[test]
fn a_source_inside_the_project_reads_and_one_outside_does_not() {
    let f = fixture();
    let child = f.project.join("chapters").join("one.tex");
    fs::write(&child, "x").unwrap();
    fs::write(f.outside.join("secret.tex"), "s").unwrap();
    let roots = roots_of(&f, &child);
    // A child reaches its main file a folder up.
    let up = child.parent().unwrap().join("..").join("main.tex");
    assert_eq!(roots.locate(&up), Some(f.project.join("main.tex")));
    assert_eq!(roots.read_text(&child).as_deref(), Some("x"));
    let climbed = f.project.join("..").join("outside").join("secret.tex");
    assert_eq!(roots.read(&climbed), None);
    assert_eq!(roots.read(&f.outside.join("secret.tex")), None);
    assert_eq!(roots.read(&f.project.join("missing.tex")), None);
    assert_eq!(roots.read(&f.project.join("chapters")), None);
}

#[test]
fn a_network_path_is_refused_by_its_spelling() {
    let f = fixture();
    let roots = roots_of(&f, &f.project.join("main.tex"));
    assert_eq!(roots.locate(Path::new("//attacker.example/share/x.tex")), None);
    assert_eq!(read_regular(Path::new("//attacker.example/share/x.sty"), &f.project), None);
}

#[test]
fn a_source_over_the_cap_is_not_read() {
    let f = fixture();
    let big = f.project.join("big.tex");
    fs::File::create(&big).unwrap().set_len(MAX_SOURCE_BYTES + 1).unwrap();
    let roots = roots_of(&f, &big);
    assert_eq!(roots.read(&big), None);
    assert_eq!(read_regular(&big, &f.project), None);
    fs::File::create(&big).unwrap().set_len(MAX_SOURCE_BYTES).unwrap();
    assert_eq!(roots.read(&big).map(|b| b.len() as u64), Some(MAX_SOURCE_BYTES));
}

#[test]
fn a_stray_file_reads_only_its_own_folder() {
    let f = fixture();
    let stray = f.outside.join("loose.tex");
    fs::write(&stray, "x").unwrap();
    let roots = roots_of(&f, &stray);
    assert!(roots.read(&stray).is_some());
    assert_eq!(roots.read(&f.project.join("main.tex")), None);
}

#[cfg(unix)]
#[test]
fn links_and_fifos_answer_at_once() {
    use crate::services::home_io::{mkfifo, within_deadline};
    use std::os::unix::fs::symlink;
    let f = fixture();
    let zero = f.project.join("zero.tex");
    symlink("/dev/zero", &zero).unwrap();
    let pipe = f.project.join("pipe.tex");
    mkfifo(&pipe);
    let away = f.project.join("away.tex");
    fs::write(f.outside.join("secret.tex"), "s").unwrap();
    symlink(f.outside.join("secret.tex"), &away).unwrap();
    let alias = f.project.join("alias.tex");
    symlink(f.project.join("main.tex"), &alias).unwrap();
    for bad in [zero.clone(), pipe.clone(), away] {
        let roots = roots_of(&f, &bad);
        let dir = f.project.clone();
        within_deadline(move || {
            assert_eq!(roots.read(&bad), None, "{}", bad.display());
            assert_eq!(roots.locate(&bad), None);
            if bad.ends_with("zero.tex") || bad.ends_with("pipe.tex") {
                assert_eq!(read_regular(&bad, &dir), None);
            }
        });
    }
    // The user's own link to a file inside the project still reads.
    assert_eq!(roots_of(&f, &alias).read_text(&alias).as_deref(), Some("\\input{chapters/one}\n"));
}

/// The commands themselves, on a folder no project holds.
#[cfg(unix)]
#[test]
fn hostile_sources_never_hang_the_commands() {
    use super::super::{auto_engine, resolve_tex_root_blocking};
    use crate::services::home_io::{mkfifo, within_deadline};
    let f = fixture();
    let zero = f.project.join("zero.tex");
    std::os::unix::fs::symlink("/dev/zero", &zero).unwrap();
    let pipe = f.project.join("pipe.tex");
    mkfifo(&pipe);
    let child = f.project.join("child.tex");
    fs::write(&child, "% !TEX root = /dev/zero\n\\input{/dev/zero}\n\\input{zero}\n\\usepackage{fontspec}\n").unwrap();
    let naming = f.project.join("naming.tex");
    fs::write(&naming, format!("% !TEX root = {}\n\\input{{pipe}}\n", pipe.display())).unwrap();
    within_deadline(move || {
        let engines = vec!["pdflatex".to_string(), "lualatex".to_string()];
        for odd in [&zero, &pipe] {
            let spelled = odd.to_string_lossy().into_owned();
            assert_eq!(resolve_tex_root_blocking(spelled.clone()), Ok(spelled));
            assert_eq!(auto_engine(odd, &engines).as_deref(), Some("pdflatex"));
        }
        for file in [&child, &naming] {
            let spelled = file.to_string_lossy().into_owned();
            assert_eq!(resolve_tex_root_blocking(spelled.clone()), Ok(spelled));
            assert!(scan_tex_includes(file).is_empty());
        }
        assert_eq!(auto_engine(&child, &engines).as_deref(), Some("lualatex"));
    });
}

/// Openers with no closer cost one pass, not one each.
#[test]
fn unclosed_braces_are_scanned_once() {
    let started = std::time::Instant::now();
    for opener in ["\\input{", "\\usepackage[", "\\usepackage{"] {
        let text = opener.repeat(200_000);
        assert!(super::super::parse_includes(&text).is_empty());
        assert!(super::super::preamble_local_dep_names(&text).is_empty());
        assert_eq!(super::super::engine_hint_in(&text), None);
    }
    assert!(started.elapsed() < std::time::Duration::from_secs(20));
}
