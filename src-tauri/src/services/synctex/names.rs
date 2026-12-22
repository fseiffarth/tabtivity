//! Which recorded `Input:` names are worth canonicalising for a source file.
//! APFS and NTFS build an `\input` spelled in another letter case (APFS also in
//! another Unicode form) than the file on disk, and the map records the
//! `\input`'s spelling. This only picks candidates: the canonical paths decide,
//! so a case-sensitive disk still tells two such files apart.

use std::ffi::OsStr;
use std::path::Path;

pub(super) fn may_be(recorded: &str, wanted: &OsStr) -> bool {
    let Some(name) = Path::new(recorded).file_name() else {
        return false;
    };
    if name == wanted {
        return true;
    }
    let (a, b) = (name.to_string_lossy(), wanted.to_string_lossy());
    if a.to_lowercase() == b.to_lowercase() {
        return true;
    }
    // Composed and decomposed accents differ byte for byte, and folding them
    // takes a crate: any two non-ASCII names of one extension are candidates.
    !a.is_ascii() && !b.is_ascii() && extension(&a).eq_ignore_ascii_case(extension(&b))
}

fn extension(name: &str) -> &str {
    name.rsplit_once('.').map_or("", |(_, ext)| ext)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn case_and_unicode_form_make_candidates_and_other_names_do_not() {
        assert!(may_be("./Chapter.tex", OsStr::new("chapter.TEX")));
        // Composed against decomposed "é".
        assert!(may_be("./r\u{e9}sum\u{e9}.tex", OsStr::new("re\u{301}sume\u{301}.tex")));
        assert!(!may_be("./a.tex", OsStr::new("b.tex")));
        assert!(!may_be("./\u{e9}.sty", OsStr::new("\u{e9}.tex")));
    }

    #[cfg(unix)]
    #[test]
    fn canonicalisation_still_decides_between_candidates() {
        use super::super::{input_tags, parse_preamble, Spelling};
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path();
        std::fs::write(base.join("Part.tex"), "x").unwrap();
        let wanted = base.join("Part.tex").to_string_lossy().into_owned();
        let pre = parse_preamble("Input:1:./part.tex\n");
        // No such file, or another one (a case-sensitive disk): not a match
        // for the exact-name fallback, nor by canonical path.
        std::fs::write(base.join("part.tex"), "y").unwrap();
        if std::fs::read_to_string(base.join("Part.tex")).unwrap() == "x" {
            assert!(input_tags(&pre, &wanted, &Spelling::new(base)).is_empty());
            // One file under both spellings, as a case-folding disk has it.
            std::fs::remove_file(base.join("part.tex")).unwrap();
            std::os::unix::fs::symlink("Part.tex", base.join("part.tex")).unwrap();
        }
        assert_eq!(input_tags(&pre, &wanted, &Spelling::new(base)).into_iter().collect::<Vec<_>>(), [1]);
    }
}
