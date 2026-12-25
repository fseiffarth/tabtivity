//! The names byte-sync never moves: a `.git` entry (git state travels as
//! commits, `services::git_peer`) and the app's own folder in a project, under
//! its current and its older name.
//!
//! One predicate for every place that decides what crosses, because the
//! question is not how a name is spelled but what the disk under the mirror
//! makes of it. The host picks the names. On a case-insensitive disk a host's
//! `.GIT/hooks/pre-commit` lands in the mirror's real `.git`, and the user's
//! next `git commit` there runs it. The answer is the same on every OS: a
//! case-insensitive disk can be mounted on Linux, and a mirror can be moved.
//!
//! What counts as another spelling of a reserved name (the rules git applies
//! itself before it checks a path out, `is_hfs_dotgit` and `is_ntfs_dotgit`,
//! and a little more):
//!
//! - **Case**: ASCII letters in any case, and the two characters outside ASCII
//!   that fold to an ASCII letter (U+017F long s, U+212A Kelvin sign).
//! - **Ignored characters** (HFS+, and Linux's case-folding directories):
//!   the zero-width, bidirectional and byte-order marks HFS+ leaves out of a
//!   comparison, and the rest of Unicode's default-ignorable set. There is no
//!   other normalisation to undo: the reserved names are ASCII, and the Kelvin
//!   sign is the only character whose canonical form is an ASCII letter.
//! - **Windows (Win32, NTFS)**: trailing dots and spaces, which are dropped; a
//!   stream suffix (`.git::$INDEX_ALLOCATION`, `.git:x`); a backslash, which
//!   ends the component; and the 8.3 short name, numbered (`GIT~1`, `GIT~2`)
//!   or in the hashed form NTFS turns to after a few collisions (`GI7D29~1`).
//!
//! The rules are applied together, so a name mixing two of them is caught too.

use std::ffi::OsStr;

const DOT_GIT: &str = ".git";

/// Whether some disk a mirror can live on reads path component `name` as `.git`.
pub fn is_dot_git(name: &str) -> bool {
    aliases(&folded(name), DOT_GIT)
}

/// Whether some disk a mirror can live on reads path component `name` as one of
/// the names byte-sync leaves alone: `.git`, or the app's project folder.
pub fn is_reserved(name: &str) -> bool {
    let name = folded(name);
    [DOT_GIT, crate::brand::PROJECT_DIR, crate::brand::LEGACY_PROJECT_DIR].iter().any(|reserved| aliases(&name, reserved))
}

/// Whether any component of project-relative `rel` is reserved ([`is_reserved`]).
pub fn on_reserved_path(rel: &str) -> bool {
    rel.split(['/', '\\']).any(is_reserved)
}

/// Refuse to read or write a mirror path one of whose components is reserved.
/// The walks already leave such entries out, so this answers a path that was
/// named rather than walked, and holds the write if a walk ever misses one.
pub(super) fn refuse(parts: &[&OsStr], rel: &str) -> Result<(), String> {
    match parts.iter().map(|part| part.to_string_lossy()).find(|part| is_reserved(part)) {
        Some(part) => Err(format!(
            "refusing '{rel}': '{part}' is, or on some disks becomes, a git folder or this app's own folder, and those are never synced"
        )),
        None => Ok(()),
    }
}

/// `--exclude` patterns for the reserved names, plain and in any ASCII case.
/// The list of files handed to rsync already leaves out every spelling; these
/// hold the commonest ones a second time. The `/***` form is the one that holds
/// a listed file below such a folder: with `--files-from` rsync does not judge
/// the folders above a listed path. No pattern may match a name [`is_reserved`]
/// lets through, or rsync would drop a listed file.
pub(super) fn rsync_excludes() -> impl Iterator<Item = String> {
    [DOT_GIT, crate::brand::PROJECT_DIR, crate::brand::LEGACY_PROJECT_DIR].into_iter().flat_map(|name| {
        let any_case: String = name
            .chars()
            .map(|c| match c.is_ascii_alphabetic() {
                true => format!("[{}{}]", c.to_ascii_lowercase(), c.to_ascii_uppercase()),
                false => c.to_string(),
            })
            .collect();
        [format!("--exclude={name}"), format!("--exclude={any_case}"), format!("--exclude={any_case}/***")]
    })
}

/// `name` without the characters a disk may ignore, in lower case.
fn folded(name: &str) -> String {
    name.chars()
        .filter(|c| !is_ignorable(*c))
        .map(|c| match c {
            '\u{17f}' => 's',
            '\u{212a}' => 'k',
            c => c.to_ascii_lowercase(),
        })
        .collect()
}

/// Unicode's default-ignorable code points; they include all that HFS+ ignores
/// (U+200C to 200F, 202A to 202E, 206A to 206F, FEFF).
fn is_ignorable(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}'..='\u{1160}' | '\u{17b4}'..='\u{17b5}'
        | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}'
        | '\u{ffa0}' | '\u{fff0}'..='\u{fff8}' | '\u{1bca0}'..='\u{1bca3}'
        | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}')
}

/// Whether [`folded`] `name` is `reserved` (a dot and ASCII letters) or a
/// Windows alias of it.
fn aliases(name: &str, reserved: &str) -> bool {
    let name = name.split([':', '\\']).next().unwrap_or_default().trim_end_matches(['.', ' ']);
    let reserved = reserved.to_ascii_lowercase();
    name == reserved || is_short_name_of(name, reserved.trim_start_matches('.'))
}

/// Whether `name` has the shape of an 8.3 short name of `.<base>`: the first
/// six letters of `base` (fewer once the number needs the room) or its first
/// two and four hex digits, then `~` and a number.
fn is_short_name_of(name: &str, base: &str) -> bool {
    let Some((stem, number)) = name.split_once('~') else { return false };
    if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let whole = &base[..base.len().min(6)];
    let shortened = !stem.is_empty() && whole.starts_with(stem) && name.len() == 8;
    let hashed = stem.len() == 6
        && base.get(..2).and_then(|two| stem.strip_prefix(two)).is_some_and(|hash| hash.bytes().all(|b| b.is_ascii_hexdigit()));
    stem == whole || shortened || hashed
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Spellings of `.git` some disk resolves to it.
    const GIT_SPELLINGS: &[&str] = &[
        ".git",
        ".GIT",
        ".Git",
        ".giT",
        // HFS+ and case-folding Linux directories: ignored characters.
        ".g\u{200c}it",
        "\u{200b}.git",
        ".GI\u{200d}T",
        ".git\u{feff}",
        ".\u{202e}git",
        ".gi\u{206a}t",
        ".g\u{ad}it",
        ".git\u{fe0f}",
        // Win32 and NTFS.
        ".git.",
        ".git ",
        ".Git. . ",
        ".git::$INDEX_ALLOCATION",
        ".GIT:stream",
        ".git. :stream",
        ".git\\hooks",
        "GIT~1",
        "git~1",
        "Git~2",
        "GIT~12",
        "git~1.",
        "GIT~1::$INDEX_ALLOCATION",
        "GI7D29~1",
        // Two families at once.
        ".G\u{200c}IT. ",
        "g\u{200c}it~1",
    ];

    /// Ordinary names close to a reserved one.
    const ORDINARY: &[&str] = &[
        ".gitignore",
        ".GITIGNORE",
        ".gitattributes",
        ".gitmodules",
        ".gitkeep",
        ".github",
        ".gitlab-ci.yml",
        ".git2",
        ".git-credentials",
        ".git.txt",
        ".git .txt",
        "git",
        "GIT",
        "x.git",
        "project.git",
        "..git",
        " .git",
        ".gi",
        ".gït",
        ".g it",
        "GIT~",
        "GIT~x",
        "GIT~1.txt",
        "GITHUB~1",
        "GITIGN~1",
        "draft~1",
        "gifts~2.md",
        "git~1~2",
        ".",
        "..",
        "",
        " ",
        ":",
    ];

    #[test]
    fn every_spelling_a_disk_reads_as_dot_git_is_reserved() {
        for name in GIT_SPELLINGS {
            assert!(is_dot_git(name), "{name:?}");
            assert!(is_reserved(name), "{name:?}");
            assert!(on_reserved_path(&format!("a/{name}/config")), "{name:?}");
        }
    }

    #[test]
    fn ordinary_names_are_not_reserved() {
        for name in ORDINARY {
            assert!(!is_dot_git(name), "{name:?}");
            assert!(!is_reserved(name), "{name:?}");
        }
        assert!(!on_reserved_path("src/.github/workflows/ci.yml"));
        assert!(!on_reserved_path(""));
    }

    #[test]
    fn the_apps_folder_is_reserved_under_both_names_and_every_spelling() {
        for dir in [crate::brand::PROJECT_DIR, crate::brand::LEGACY_PROJECT_DIR] {
            let base = dir.trim_start_matches('.');
            let short = &base[..base.len().min(6)];
            for name in [
                dir.to_string(),
                dir.to_ascii_uppercase(),
                format!("{dir}. "),
                format!("{dir}:x"),
                format!(".\u{200c}{base}"),
                format!("{}~1", short.to_ascii_uppercase()),
                format!("{}~10", &short[..5]),
                format!("{}0A1F~1", &short[..2]),
            ] {
                assert!(is_reserved(&name), "{name:?}");
                assert!(!is_dot_git(&name), "{name:?}");
            }
            for name in [base.to_string(), format!("{dir}2"), format!("{dir}.json"), format!("{short}~1.md")] {
                assert!(!is_reserved(&name), "{name:?}");
            }
        }
    }

    #[test]
    fn letters_outside_ascii_that_fold_to_ascii_are_folded() {
        assert_eq!(folded("\u{212a}\u{17f}A"), "ksa");
    }
}
