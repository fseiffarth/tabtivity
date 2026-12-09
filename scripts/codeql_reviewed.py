#!/usr/bin/env python3
"""Remove only reviewed CodeQL false positives from the report uploaded to GitHub.

An exception matches one rule, file, and the exact source text of the flagged
line, plus one of two hashes:

- "sha256": the entire source file, at the recorded line. Any edit to the file
  expires it. The default, and the only scope allowed for most findings.
- "context_sha256": the flagged line and WINDOW lines on each side, wherever
  that text now sits in the file. Edits elsewhere and line shifts keep it; an
  edit near the flagged line expires it. Allowed only in test code and for
  rust/hard-coded-cryptographic-value (see window_allowed), because in real
  code a change outside the window can alter what reaches the flagged line.

Removed results stay in a separate JSON audit report. GitHub does not honor
SARIF suppressions; Rust also lacks inline suppression.

Usage:
  codeql_reviewed.py <dir of *.sarif>   filter the reports in place (CI)
  codeql_reviewed.py --check            list entries that no longer match
  codeql_reviewed.py --refresh <path>   re-hash a re-checked file's entries
  codeql_reviewed.py --add <rule> <path> <line> <reason> [--window]
"""

import hashlib
import json
from pathlib import Path
import re
import sys
from urllib.parse import unquote

WINDOW = 10
WINDOW_RULES = {"rust/hard-coded-cryptographic-value"}
TEST_PATH = re.compile(r"(^|/)(tests?|__tests__)/|(^|/)tests?\.rs$|_tests?\.rs$|\.test\.[jt]sx?$|\.spec\.[jt]sx?$")
REVIEWS = Path(".github/codeql/reviewed.json")


def window_hash(lines, line):
    """SHA-256 of the 1-based `line` and WINDOW lines around it, trailing space dropped."""
    lo, hi = max(0, line - 1 - WINDOW), min(len(lines), line + WINDOW)
    return hashlib.sha256("\n".join(l.rstrip() for l in lines[lo:hi]).encode()).hexdigest()


def in_test_module(lines, line):
    """True when the 1-based `line` lies inside a top-level `#[cfg(test)] mod … {` block."""
    start = None
    for index, text in enumerate(lines):
        if start is None:
            if text.strip() == "#[cfg(test)]" and index + 1 < len(lines) and re.match(r"(pub(\([a-z]+\))? )?mod \w+ \{\s*$", lines[index + 1]):
                start = index
        elif text.rstrip() == "}":
            if start < line - 1 <= index:
                return True
            start = None
    return start is not None and start < line - 1


def window_allowed(rule, path, lines, line):
    return rule in WINDOW_RULES or bool(TEST_PATH.search(path)) or in_test_module(lines, line)


def entry_matches(review, lines, line, source):
    """Whether `review` covers a finding at the 1-based `line` of a file whose
    lines are `lines` and whose bytes hash to `source`."""
    if line < 1 or line > len(lines) or lines[line - 1].strip() != review["source"]:
        return False
    if "context_sha256" in review:
        return window_allowed(review["rule"], review["path"], lines, line) and window_hash(lines, line) == review["context_sha256"]
    return review.get("line") == line and hashlib.sha256(source).hexdigest() == review["sha256"]


def load_source(root, relative):
    path = (root / relative).resolve()
    if not path.is_relative_to(root.resolve()) or not path.is_file():
        return None
    source = path.read_bytes()
    return source, source.decode("utf-8").splitlines()


def filter_report(report, reviews, root):
    """Return the report and an audit trail; unmatched results remain intact."""
    by_key = {}
    for review in reviews:
        if not review["reason"].strip():
            raise ValueError("a reviewed finding needs a reason")
        by_key.setdefault((review["rule"], review["path"]), []).append(review)
    files = {}

    removed = []
    for run in report.get("runs", []):
        kept = []
        for result in run.get("results", []):
            # Only a result with one exact primary location may be reviewed.
            locations = result.get("locations", [])
            review = None
            if len(locations) == 1:
                physical = locations[0].get("physicalLocation", {})
                uri = unquote(physical.get("artifactLocation", {}).get("uri", ""))
                region = physical.get("region", {})
                line = region.get("startLine")
                candidates = by_key.get((result.get("ruleId"), uri), [])
                if candidates and isinstance(line, int) and region.get("endLine", line) == line:
                    if uri not in files:
                        files[uri] = load_source(root, uri)
                    loaded = files[uri]
                    if loaded is not None:
                        review = next((r for r in candidates if entry_matches(r, loaded[1], line, loaded[0])), None)
            if review is None:
                kept.append(result)
            else:
                removed.append({"review": review, "result": result})
        run["results"] = kept
    return report, removed


def entry_lines(review, root):
    """The 1-based lines where `review` still matches its file (empty when stale)."""
    loaded = load_source(root, review["path"])
    if loaded is None:
        return []
    source, lines = loaded
    if "context_sha256" in review:
        return [n for n in range(1, len(lines) + 1) if entry_matches(review, lines, n, source)]
    return [review["line"]] if entry_matches(review, lines, review["line"], source) else []


def check(reviews, root):
    """Entries that no longer match their file: printed as GitHub warnings."""
    stale = [r for r in reviews if not entry_lines(r, root)]
    for r in stale:
        print(f"::warning file={r['path']},line={r['line']}::Reviewed CodeQL false positive no longer matches "
              f"({r['rule']}); its finding shows again until someone re-checks it and runs "
              f"scripts/codeql_reviewed.py --refresh {r['path']}")
    print(f"{len(reviews) - len(stale)} reviewed findings still match; {len(stale)} expired")
    return stale


def refresh(reviews, root, relative):
    """Re-hash the entries of one file after a person re-checked it. An entry
    whose source text now sits on a different line follows it only when that
    text occurs once; otherwise it is left for a hand edit."""
    loaded = load_source(root, relative)
    if loaded is None:
        raise SystemExit(f"{relative}: no such file in the repository")
    source, lines = loaded
    changed = 0
    for review in (r for r in reviews if r["path"] == relative):
        at = [n for n, text in enumerate(lines, 1) if text.strip() == review["source"]]
        line = review["line"] if review["line"] in at else (at[0] if len(at) == 1 else None)
        if line is None:
            print(f"  {review['rule']} line {review['line']}: source text not found exactly once; edit by hand")
            continue
        review["line"] = line
        if "context_sha256" in review:
            if not window_allowed(review["rule"], relative, lines, line):
                print(f"  {review['rule']} line {line}: no longer test code; needs a whole-file review")
                continue
            review["context_sha256"] = window_hash(lines, line)
        else:
            review["sha256"] = hashlib.sha256(source).hexdigest()
        changed += 1
    print(f"{relative}: {changed} entries re-hashed")


def add(reviews, root, rule, relative, line, reason, window):
    loaded = load_source(root, relative)
    if loaded is None:
        raise SystemExit(f"{relative}: no such file in the repository")
    source, lines = loaded
    if not reason.strip() or not 1 <= line <= len(lines) or not lines[line - 1].strip():
        raise SystemExit("needs a reason and a non-blank line inside the file")
    if any((r["rule"], r["path"], r["line"]) == (rule, relative, line) for r in reviews):
        raise SystemExit(f"{rule} {relative}:{line} is already reviewed")
    entry = {"path": relative, "line": line, "source": lines[line - 1].strip(), "rule": rule}
    if window:
        if not window_allowed(rule, relative, lines, line):
            raise SystemExit(f"{relative}:{line} is not test code; a window review is not allowed for {rule}")
        entry["context_sha256"] = window_hash(lines, line)
    else:
        entry["sha256"] = hashlib.sha256(source).hexdigest()
    entry["reason"] = reason
    reviews.append(entry)
    print(f"added {rule} {relative}:{line} ({'window' if window else 'whole file'})")


def save(root, reviews):
    (root / REVIEWS).write_text(json.dumps(reviews, indent=2, ensure_ascii=False) + "\n")


def main():
    root = Path(__file__).resolve().parent.parent
    reviews = json.loads((root / REVIEWS).read_text())
    args = sys.argv[1:]
    if args[:1] == ["--check"]:
        check(reviews, root)
        return
    if args[:1] == ["--refresh"] and len(args) == 2:
        refresh(reviews, root, args[1])
        save(root, reviews)
        return
    if args[:1] == ["--add"] and len(args) in (5, 6) and args[5:] in ([], ["--window"]):
        add(reviews, root, args[1], args[2], int(args[3]), args[4], args[5:] == ["--window"])
        save(root, reviews)
        return
    if len(args) != 1 or args[0].startswith("--"):
        raise SystemExit(__doc__)
    reports = sorted(Path(args[0]).glob("*.sarif"))
    if not reports:
        raise SystemExit("No CodeQL SARIF reports found; refusing to upload an empty result")
    audit = []
    for path in reports:
        report, removed = filter_report(json.loads(path.read_text()), reviews, root)
        path.write_text(json.dumps(report))
        audit.extend({"report": path.name, **entry} for entry in removed)
        print(f"{path.name}: {len(removed)} reviewed false positives; all other findings retained")
        for entry in removed:
            review = entry["review"]
            print(f"  {review['rule']} {review['path']}:{review['line']}: {review['reason']}")
    # Keep the complete findings and reasons in the runner's output directory.
    # upload-sarif reads only *.sarif, so this audit is never a second analysis.
    (Path(args[0]) / "reviewed-results.json").write_text(json.dumps(audit, indent=2) + "\n")


if __name__ == "__main__":
    main()
