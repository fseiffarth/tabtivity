//! **Mark up** on a text document (`services::markups::Kind::Text`): a
//! Markdown or HTML file, marked on its rendered page, which the desktop
//! viewer cuts into sheets and sends as pages (`SheetMarkup.tsx`).
//!
//! Unlike a PDF it is its own source: no marked copy is baked, and the round's
//! undo keeps the file itself. What counts as one is decided here, by its name
//! *and* its bytes ([`kind`]); what the prompt says of it is here too.

use super::files::FilesError;
use super::markup::MarkupError;

/// What a proven text document is called among the sources' media types.
pub(super) const TEXT_KIND: &str = "text/document";
/// The largest one (`pdfMarkup.ts` `MAX_MARKUP_TEXT`).
pub const MAX_TEXT_SOURCE: usize = 4 * 1024 * 1024;
/// What the Markdown and HTML viewers open (`fileUtils.ts`), lower case.
const TEXT_EXTENSIONS: [&str; 7] = ["md", "markdown", "mdown", "mkd", "mdx", "html", "htm"];

/// `DEFAULT_INSTRUCTION` for a text document: it has no sources behind it.
/// Mirrored in `mobile-web/src/markupInstruction.ts` (test below), as the next.
pub const DEFAULT_TEXT_INSTRUCTION: &str = "Read every mark (strike-throughs, insertions, circled parts, margin notes) and list the changes they ask for, and any mark you could not read. Do not change any file yet — not this document, not any other file — until I tell you which changes to make.";
/// `DEFAULT_APPLY_INSTRUCTION` for a text document.
pub const DEFAULT_TEXT_APPLY_INSTRUCTION: &str = "Make the changes these marks ask for (strike-throughs, insertions, circled parts, margin notes) in the document itself: it is its own source, there is nothing to rebuild. Afterwards list what you changed, and any mark you could not read.";

/// The prompt's line about what its pages and pictures are. The pictures draw
/// the page's text where it stands and nothing else, so an agent must not
/// read a missing image out of them.
pub(super) const TEXT_LINE: &str = "I marked its rendered page, cut into pages of equal height. The pictures below are a simplified drawing of that page (the text where it stands, no images or styling); the words quoted for each mark are exact, as rendered. The file itself is the source: edit that file, there is nothing to rebuild.";
/// The same for `markup_read` (`services::markup_mcp`), which shows no picture.
pub const TEXT_SOURCE_LINE: &str = "The marks are on its rendered page, cut into pages of equal height; the file itself is the source.";

/// Whether `name` is a Markdown or HTML file's, in any case.
pub fn is_text_name(name: &str) -> bool {
    let Some((stem, ext)) = name.rsplit_once('.') else { return false };
    !stem.is_empty() && TEXT_EXTENSIONS.iter().any(|known| ext.eq_ignore_ascii_case(known))
}

/// The media type of a source called `leaf` whose bytes were sniffed as
/// `sniffed`: [`TEXT_KIND`] for a text document, `sniffed` for anything else. A
/// file with a document's name that is a PDF or a picture by its bytes stays
/// one; any other that is not plain UTF-8 text is refused.
pub(super) fn kind(leaf: &str, bytes: &[u8], sniffed: &'static str) -> Result<&'static str, MarkupError> {
    if !is_text_name(leaf) || sniffed == "application/pdf" || sniffed.starts_with("image/") {
        return Ok(sniffed);
    }
    if bytes.len() > MAX_TEXT_SOURCE {
        return Err(MarkupError::Files(FilesError::TooLarge));
    }
    if bytes.contains(&0) || std::str::from_utf8(bytes).is_err() {
        return Err(MarkupError::Unsupported);
    }
    Ok(TEXT_KIND)
}

/// One of the prompt's fixed lines written for a PDF, for a document.
pub(super) fn worded(line: &str) -> String {
    line.replace("the PDF", "the document")
}

#[cfg(test)]
mod tests {
    use super::super::markup::*;
    use super::super::{files, inbox};
    use super::*;
    use crate::services::markup_rounds::{self, NoUndo, Owner};
    use std::fs;
    use std::path::{Path, PathBuf};

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\x04\xb0\0\0\x06\x72\x08\x06\0\0\0\0\0\0\0";
    const TEXT: &str = "# Title\n\nteh cat\n";

    fn project(rel: &[&str], bytes: &[u8]) -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let path = rel.iter().fold(root.clone(), |at, part| at.join(part));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
        (dir, root, path)
    }

    fn page(n: u32) -> LocalPage {
        let mark = Mark::Box { color: Color::Yellow, rect: [10.0, 10.0, 40.0, 12.0], comment: None };
        let anchors = vec![Anchor { mark: 0, how: How::On, words: "teh cat".into(), line: String::new() }];
        LocalPage { n, size: [800.0, 1100.0], marks: vec![mark], layer_png: PNG.to_vec(), composed: true, anchors }
    }

    fn submit(root: &Path, path: &Path, pages: Vec<LocalPage>, picture: Option<Vec<u8>>, instruction: Option<&str>, undo: UndoRequest) -> Result<Submitted, MarkupError> {
        submit_local_with_undo(root, path, pages, picture, instruction.map(Into::into), None, Some("r1".into()), Some("mk-00000001".into()), None, undo)
    }

    fn list() -> UndoRequest<'static> {
        UndoRequest { mode: Mode::List, target: Err(NoUndo::Failed) }
    }

    fn git_repo(root: &Path) {
        let commit = ["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "i"];
        for args in [&["init", "-q"][..], &["add", "-A"], &commit] {
            let mut git = std::process::Command::new("git");
            for name in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY"] {
                git.env_remove(name);
            }
            assert!(git.args(args).current_dir(root).output().unwrap().status.success(), "git {args:?}");
        }
    }

    #[test]
    fn a_documents_name_is_a_markdown_or_html_files() {
        for name in ["a.md", "A.MD", "notes.v2.markdown", "a.mdown", "a.mkd", "a.mdx", "index.html", "x.HTM"] {
            assert!(is_text_name(name), "{name}");
        }
        for name in ["a.txt", "md", ".md", "a.mdz", "a.html.pdf", "a.svg", "a.xhtml", ""] {
            assert!(!is_text_name(name), "{name}");
        }
    }

    #[test]
    fn a_documents_pages_go_out_without_a_copy_and_name_the_file_as_the_source() {
        for leaf in ["notes.md", "page.html"] {
            let (_dir, root, path) = project(&["docs", leaf], TEXT.as_bytes());
            let done = submit(&root, &path, vec![page(3), page(1)], None, None, list()).unwrap();
            assert_eq!((done.marked.clone(), done.mode, done.no_undo), (None, Mode::List, None));
            let prompt = &done.prompt;
            assert!(prompt.starts_with(&format!("I marked these changes by hand on `docs/{leaf}`.\nThese marks are markup `mk-00000001`")), "{prompt}");
            assert!(prompt.contains(TEXT_LINE) && prompt.contains(DEFAULT_TEXT_INSTRUCTION), "{prompt}");
            assert!(prompt.contains("- p1 m1: yellow highlight on \"teh cat\"\n- p3 m1: "), "{prompt}");
            assert!(prompt.contains("I am looking at the document, not at this chat") && prompt.contains("button beside the document"), "{prompt}");
            assert!(!prompt.contains("PDF") && !prompt.contains("arked copy"), "{prompt}");
            assert_eq!(fs::read_to_string(&path).unwrap(), TEXT, "only read");
            // The two page pictures, and nothing else, were stored.
            assert_eq!(fs::read_dir(root.join(inbox::INBOX_DIR)).unwrap().filter(|e| e.as_ref().unwrap().path().extension().is_some_and(|x| x == "png")).count(), 2);
        }
    }

    #[test]
    fn the_users_own_instruction_is_sent_as_written() {
        let (_dir, root, path) = project(&["a.md"], TEXT.as_bytes());
        let done = submit(&root, &path, vec![page(1)], None, Some("Fix the PDF sources."), list()).unwrap();
        assert!(done.prompt.contains("\nFix the PDF sources.\n") && !done.prompt.contains(DEFAULT_TEXT_INSTRUCTION), "{}", done.prompt);
    }

    #[test]
    fn what_is_no_text_is_refused_before_any_write() {
        let (_dir, root, path) = project(&["a.md"], b"caf\xe9\n");
        let inbox_there = || root.join(inbox::INBOX_DIR).exists();
        assert_eq!(submit(&root, &path, vec![page(1)], None, None, list()), Err(MarkupError::Unsupported), "not UTF-8");
        fs::write(&path, b"a\0b").unwrap();
        assert_eq!(submit(&root, &path, vec![page(1)], None, None, list()), Err(MarkupError::Unsupported), "a NUL");
        fs::write(&path, vec![b'a'; MAX_TEXT_SOURCE + 1]).unwrap();
        assert_eq!(submit(&root, &path, vec![page(1)], None, None, list()), Err(MarkupError::Files(files::FilesError::TooLarge)));
        fs::write(&path, TEXT).unwrap();
        assert_eq!(submit(&root, &path, vec![page(1)], Some(PNG.to_vec()), None, list()), Err(MarkupError::Unsupported), "a picture source's copy");
        // Text by another name.
        let other = root.join("a.txt");
        fs::write(&other, TEXT).unwrap();
        assert_eq!(submit(&root, &other, vec![page(1)], None, None, list()), Err(MarkupError::Unsupported));
        let hidden = root.join(".git").join("a.md");
        fs::create_dir_all(hidden.parent().unwrap()).unwrap();
        fs::write(&hidden, TEXT).unwrap();
        assert_eq!(submit(&root, &hidden, vec![page(1)], None, None, list()), Err(MarkupError::HiddenPath));
        let (_elsewhere, _, outside) = project(&["a.md"], TEXT.as_bytes());
        assert_eq!(submit(&root, &outside, vec![page(1)], None, None, list()), Err(MarkupError::OutsideProject));
        assert!(!inbox_there());
    }

    #[cfg(unix)]
    #[test]
    fn a_document_behind_a_link_is_refused() {
        let (_dir, root, _) = project(&["a.md"], TEXT.as_bytes());
        let (_elsewhere, _, outside) = project(&["b.md"], TEXT.as_bytes());
        std::os::unix::fs::symlink(&outside, root.join("link.md")).unwrap();
        assert_eq!(submit(&root, &root.join("link.md"), vec![page(1)], None, None, list()), Err(MarkupError::Files(files::FilesError::NotFound)));
    }

    /// The round edits the marked file itself: the undo puts it back, also one
    /// git does not track.
    #[test]
    fn an_apply_round_can_be_undone_in_the_file_itself() {
        for ignored in [false, true] {
            let (_dir, root, path) = project(&["docs", "notes.md"], TEXT.as_bytes());
            if ignored {
                fs::write(root.join(".gitignore"), "docs/\n").unwrap();
            }
            git_repo(&root);
            let state = tempfile::tempdir().unwrap();
            let owner = Owner::Desktop { project: "p".into() };
            let undo = UndoRequest { mode: Mode::Apply, target: Ok(UndoTarget { state_dir: state.path(), owner: owner.clone() }) };
            let done = submit(&root, &path, vec![page(1)], None, None, undo).unwrap();
            assert_eq!((done.mode, done.no_undo), (Mode::Apply, None), "ignored: {ignored}");
            assert!(done.prompt.contains(DEFAULT_TEXT_APPLY_INSTRUCTION) && !done.prompt.contains("rebuild it"), "{}", done.prompt);
            let id = done.undo.unwrap();
            fs::write(&path, "# Title\n\nthe cat\n").unwrap();
            markup_rounds::settle(state.path(), &id, &owner).unwrap();
            markup_rounds::undo(state.path(), &id, &owner).unwrap();
            assert_eq!(fs::read_to_string(&path).unwrap(), TEXT, "ignored: {ignored}");
        }
    }

    #[test]
    fn a_pdf_named_like_a_document_stays_a_pdf() {
        assert_eq!(kind("a.md", b"%PDF-1.4", "application/pdf"), Ok("application/pdf"));
        assert_eq!(kind("a.pdf", b"\xff", "application/octet-stream"), Ok("application/octet-stream"));
        assert_eq!(kind("a.md", "\u{feff}# ü".as_bytes(), "text/plain"), Ok(TEXT_KIND));
    }

    #[test]
    fn the_viewer_shows_the_same_defaults_and_bound() {
        let phone = include_str!("../../../../mobile-web/src/markupInstruction.ts");
        for (name, text) in [("DEFAULT_TEXT_MARKUP_INSTRUCTION", DEFAULT_TEXT_INSTRUCTION), ("DEFAULT_TEXT_MARKUP_APPLY_INSTRUCTION", DEFAULT_TEXT_APPLY_INSTRUCTION)] {
            let held = phone.split_once(&format!("{name} =")).map(|(_, rest)| rest.trim_start()).unwrap_or_default();
            assert!(held.starts_with(&format!("\"{text}\";")), "markupInstruction.ts must hold {name} verbatim");
        }
    }
}
