//! Where a PDF's marks came from in its sources: the SyncTeX half of the
//! markup prompt (`markup.rs`).

use std::collections::BTreeMap;
use std::path::Path;

use super::markup::{Mark, MarkupPage, ResolvedSource};

/// Marks whose source line is looked up, all pages together — more than a
/// prompt has room to name.
const MAX_SOURCE_LOOKUPS: usize = 400;

/// The point of a mark SyncTeX is asked about: a stroke's, a box's or a
/// stamp's middle, a note's first line — beside the line it is about, in a
/// margin.
fn probe(mark: &Mark) -> (f64, f64) {
    match mark {
        Mark::Ink { points, .. } => {
            let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
            for [x, y, _] in points {
                (x0, y0, x1, y1) = (x0.min(*x), y0.min(*y), x1.max(*x), y1.max(*y));
            }
            ((x0 + x1) / 2.0, (y0 + y1) / 2.0)
        }
        Mark::Box { rect: [x, y, w, h], .. } => (x + w / 2.0, y + h / 2.0),
        Mark::Text { at: [x, y], size, .. } => (*x, y + size / 2.0),
        Mark::Stamp { at: [x, y], .. } => (*x, *y),
    }
}

/// Where each mark came from in the sources, by `(page, mark index)`, as the
/// SyncTeX map beside a project PDF says: `path:line`, project-relative. Empty
/// for an outbox copy (no map beside it), a PDF with no map or a map from an
/// older build than the PDF. A source outside the project (a class file in
/// the TeX tree), one saved since the build (its line numbers have moved, and
/// a wrong line sends the agent to the wrong place) or one whose name could
/// speak in the prompt is left out.
/// Marks are in the page's displayed points from its top left, as reverse
/// search clicks are (`services::synctex`).
pub(super) fn source_lines(root: &Path, source: &ResolvedSource, pages: &[MarkupPage]) -> BTreeMap<(u32, usize), String> {
    let mut found = BTreeMap::new();
    let ResolvedSource::Files(rel) = source else {
        return found;
    };
    let pdf = root.join(rel);
    let status = crate::services::synctex::status(&pdf);
    if !status.is_current() {
        return found;
    }
    let mut points: BTreeMap<u32, Vec<(f64, f64)>> = BTreeMap::new();
    let mut asked: BTreeMap<u32, Vec<usize>> = BTreeMap::new();
    let mut count = 0usize;
    'pages: for page in pages {
        for (index, mark) in page.marks.iter().enumerate() {
            if count == MAX_SOURCE_LOOKUPS {
                break 'pages;
            }
            count += 1;
            points.entry(page.n).or_default().push(probe(mark));
            asked.entry(page.n).or_default().push(index);
        }
    }
    for (page, answers) in crate::services::synctex::resolve_pages(&pdf, &points) {
        for (index, answer) in asked.get(&page).into_iter().flatten().zip(answers) {
            let Some((input, line)) = answer else { continue };
            // Spelled as `resolve_pages` spells an input (both under the PDF folder
            // as given), so a plain comparison finds it.
            if status.is_edited(&input) {
                continue;
            }
            // SyncTeX spells a source under the PDF's folder as given
            // (`services::synctex`), and `pdf` is `root.join(rel)`, so a
            // source in the project strips against `root` as given — minus
            // Windows' `\\?\` prefix, which SyncTeX never hands back.
            let input = Path::new(&input);
            let Ok(inside) = input.strip_prefix(root).or_else(|_| input.strip_prefix(crate::paths::display_path(root))) else { continue };
            // A map naming a file that is gone comes back un-canonicalised, so
            // a `..` in it could still climb out of the project.
            if inside.components().any(|c| !matches!(c, std::path::Component::Normal(_))) {
                continue;
            }
            let Some(name) = inside.to_str().map(|name| name.replace('\\', "/")) else { continue };
            if name.is_empty() || name.chars().any(|c| c.is_control() || c == '`') {
                continue;
            }
            found.insert((page, *index), format!("{name}:{line}"));
        }
    }
    found
}
