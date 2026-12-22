//! The `biber` pass of a build without `latexmk` (which would run it itself).
//! biblatex's default backend writes a `.bcf` and nothing `bibtex` can read, so
//! without this every citation stays `[?]`. Pure; `tex.rs` runs it.

use std::path::Path;

/// The argv after `biber`, run in the source's folder (where the `.bib` paths
/// are relative to). `--noconf`: a `biber.conf` in the project is not read.
pub(super) fn biber_args(stem: &str, out_dir: Option<&str>) -> Vec<String> {
    let mut args = vec!["--noconf".to_string()];
    match out_dir {
        Some(out) => {
            args.push(format!("--output-directory={out}"));
            args.push(Path::new(out).join(stem).to_string_lossy().into_owned());
        }
        // A name starting with `-` must not read as an option.
        None if stem.starts_with('-') => args.push(format!("./{stem}")),
        None => args.push(stem.to_string()),
    }
    args
}

/// Said when the document needs `biber` and there is none.
pub(super) const BIBER_MISSING_NOTE: &str = "This document's bibliography needs biber, which is not installed, so its citations stay unresolved. Install latexmk and biber with your TeX distribution's package manager (TeX Live, MacTeX or BasicTeX: tlmgr install latexmk biber).";

/// The notes of a direct build, one after the other.
pub(super) fn driver_note(notes: [Option<&str>; 2]) -> Option<String> {
    let said: Vec<&str> = notes.into_iter().flatten().collect();
    (!said.is_empty()).then(|| said.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn biber_reads_no_project_config_and_follows_the_output_folder() {
        assert_eq!(biber_args("main", None), ["--noconf", "main"]);
        assert_eq!(biber_args("-x", None), ["--noconf", "./-x"]);
        let out = Path::new("p").join("build").to_string_lossy().into_owned();
        let args = biber_args("main", Some(&out));
        assert_eq!(args[1], format!("--output-directory={out}"));
        assert_eq!(args[2], Path::new(&out).join("main").to_string_lossy());
    }

    #[test]
    fn notes_join_and_nothing_is_no_note() {
        assert_eq!(driver_note([None, None]), None);
        assert_eq!(driver_note([Some("a."), Some("b.")]).as_deref(), Some("a. b."));
        assert_eq!(driver_note([None, Some("b.")]).as_deref(), Some("b."));
    }
}
