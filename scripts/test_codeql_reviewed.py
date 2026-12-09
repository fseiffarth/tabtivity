import copy
import hashlib
from pathlib import Path
import tempfile
import unittest

from codeql_reviewed import add, check, filter_report, in_test_module, refresh, window_hash


class ReviewedFindingsTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / "source.rs").write_text("// trusted startup directory\nread(state_dir)\n")
        self.review = {
            "path": "source.rs", "rule": "rust/path-injection", "line": 2,
            "source": "read(state_dir)", "reason": "startup configuration, never request data",
            "sha256": hashlib.sha256((self.root / "source.rs").read_bytes()).hexdigest(),
        }
        self.result = {
            "ruleId": "rust/path-injection",
            "locations": [{"physicalLocation": {
                "artifactLocation": {"uri": "source.rs"},
                "region": {"startLine": 2, "endLine": 2},
            }}],
            "message": {"text": "a path"},
        }

    def run_filter(self, result=None, reviews=None):
        report = {"runs": [{"tool": {"driver": {"name": "CodeQL"}},
                            "results": [copy.deepcopy(result or self.result)]}]}
        return filter_report(report, [self.review] if reviews is None else reviews, self.root)

    def test_exact_match_is_removed_and_preserved_in_audit(self):
        report, audit = self.run_filter()
        self.assertEqual(report["runs"][0]["results"], [])
        self.assertEqual(audit, [{"review": self.review, "result": self.result}])
        self.assertEqual(report["runs"][0]["tool"]["driver"]["name"], "CodeQL")

    def test_any_source_edit_expires_the_review(self):
        with (self.root / "source.rs").open("a") as source:
            source.write("read(request.path)\n")
        report, audit = self.run_filter()
        self.assertEqual(report["runs"][0]["results"], [self.result])
        self.assertEqual(audit, [])

    def test_different_rules_files_and_lines_still_report(self):
        for field, value in [("rule", "rust/other"), ("path", "other.rs"), ("line", 1),
                             ("source", "wrong source")]:
            with self.subTest(field=field):
                review = {**self.review, field: value}
                report, audit = self.run_filter(reviews=[review])
                self.assertEqual(report["runs"][0]["results"], [self.result])
                self.assertEqual(audit, [])

    def test_missing_or_multiple_locations_and_spanning_regions_still_report(self):
        variants = [[], [*self.result["locations"], *self.result["locations"]]]
        for locations in variants:
            result = {**self.result, "locations": locations}
            report, audit = self.run_filter(result)
            self.assertEqual(report["runs"][0]["results"], [result])
            self.assertEqual(audit, [])
        result = copy.deepcopy(self.result)
        result["locations"][0]["physicalLocation"]["region"]["endLine"] = 3
        report, audit = self.run_filter(result)
        self.assertEqual(report["runs"][0]["results"], [result])
        self.assertEqual(audit, [])

    def test_unreviewed_result_alongside_reviewed_result_survives(self):
        other = {**self.result, "ruleId": "rust/another-rule"}
        report = {"runs": [{"results": [self.result, other]}]}
        filtered, audit = filter_report(report, [self.review], self.root)
        self.assertEqual(filtered["runs"][0]["results"], [other])
        self.assertEqual(len(audit), 1)

    def test_empty_justification_is_rejected(self):
        with self.assertRaises(ValueError):
            self.run_filter(reviews=[{**self.review, "reason": " "}])

    def test_repository_reviews_are_explicit_and_well_formed(self):
        import json
        root = Path(__file__).resolve().parent.parent
        reviews = json.loads((root / ".github/codeql/reviewed.json").read_text())
        identities = set()
        for review in reviews:
            with self.subTest(path=review["path"], line=review["line"]):
                self.assertGreater(review["line"], 0)
                self.assertTrue((root / review["path"]).resolve().is_relative_to(root))
                self.assertTrue(review["source"].strip())
                self.assertTrue(review["reason"].strip())
                identity = (review["rule"], review["path"], review["line"])
                self.assertNotIn(identity, identities)
                identities.add(identity)
                if "context_sha256" in review:
                    self.assertRegex(review["context_sha256"], r"^[0-9a-f]{64}$")
                    self.assertNotIn("sha256", review)
                else:
                    self.assertRegex(review["sha256"], r"^[0-9a-f]{64}$")
        # A stale hash is allowed: it must leave findings in the upload rather
        # than fail this test and prevent the new analysis being published.


class WindowReviewTests(unittest.TestCase):
    """Window entries survive edits away from the flagged line, only where allowed."""

    TEST_FILE = [
        "fn real() {", "    log(secret);", "}", "",
        "#[cfg(test)]", "mod tests {", "    use super::*;", "",
        "    #[test]", "    fn it_works() {",
        "        assert!(ok(&args), \"{args:?}\");",
        "    }", "}", "",
    ]

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.write(self.TEST_FILE)

    def write(self, lines):
        (self.root / "lib.rs").write_text("\n".join(lines) + "\n")

    def result(self, line, rule="rust/cleartext-logging"):
        return {"ruleId": rule, "locations": [{"physicalLocation": {
            "artifactLocation": {"uri": "lib.rs"}, "region": {"startLine": line, "endLine": line}}}]}

    def filtered(self, reviews, line, rule="rust/cleartext-logging"):
        report = {"runs": [{"results": [self.result(line, rule)]}]}
        report, audit = filter_report(report, reviews, self.root)
        return len(audit) == 1

    def review(self, line=11, rule="rust/cleartext-logging"):
        reviews = []
        add(reviews, self.root, rule, "lib.rs", line, "test assertion message", True)
        return reviews

    def test_test_module_detection(self):
        lines = self.TEST_FILE
        self.assertFalse(in_test_module(lines, 2))
        self.assertTrue(in_test_module(lines, 11))
        self.assertFalse(in_test_module(lines, 14))

    def test_window_match_survives_far_edits_and_line_shifts(self):
        reviews = self.review()
        self.assertTrue(self.filtered(reviews, 11))
        shifted = ["// a new header", "// and another"] + self.TEST_FILE
        self.write(shifted)
        self.assertTrue(self.filtered(reviews, 13), "line shift keeps the review")
        self.assertFalse(self.filtered(reviews, 11), "only where the text now sits")

    def test_an_edit_inside_the_window_expires_it(self):
        reviews = self.review()
        edited = list(self.TEST_FILE)
        edited[9] = "    fn it_works_differently() {"
        self.write(edited)
        self.assertFalse(self.filtered(reviews, 11))

    def test_window_is_refused_outside_test_code(self):
        with self.assertRaises(SystemExit):
            add([], self.root, "rust/cleartext-logging", "lib.rs", 2, "real code", True)
        # Hard-coded values may use a window anywhere.
        reviews = []
        add(reviews, self.root, "rust/hard-coded-cryptographic-value", "lib.rs", 2, "zero buffer", True)
        self.assertTrue(self.filtered(reviews, 2, "rust/hard-coded-cryptographic-value"))
        # A hand-written window entry on real code never matches.
        forged = [{"path": "lib.rs", "line": 2, "source": "log(secret);", "rule": "rust/cleartext-logging",
                   "context_sha256": window_hash(self.TEST_FILE, 2), "reason": "forged"}]
        self.assertFalse(self.filtered(forged, 2))

    def test_check_and_refresh(self):
        reviews = []
        add(reviews, self.root, "rust/cleartext-logging", "lib.rs", 2, "whole file", False)
        self.assertEqual(check(reviews, self.root), [])
        self.write(["// moved"] + self.TEST_FILE)
        self.assertEqual(len(check(reviews, self.root)), 1)
        refresh(reviews, self.root, "lib.rs")
        self.assertEqual(reviews[0]["line"], 3)
        self.assertEqual(check(reviews, self.root), [])
        self.assertTrue(self.filtered(reviews, 3))


if __name__ == "__main__":
    unittest.main()
