use super::*;
use std::time::Duration;

/// CPU time this thread has used — what the complexity tests bound. Wall
/// time is not theirs to bound: in a 24-thread `cargo test` the sanitize
/// of the link-heavy body spent 0.8 s on-CPU across 6 s of wall clock.
#[cfg(unix)]
fn thread_cpu_time() -> Duration {
    let mut now = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: `now` is a valid, writable timespec for the call's duration.
    let rc = unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut now) };
    assert_eq!(rc, 0, "clock_gettime(CLOCK_THREAD_CPUTIME_ID)");
    Duration::new(now.tv_sec as u64, now.tv_nsec as u32)
}

/// Wall clock where no per-thread CPU clock is wired up (Windows CI runs
/// few enough test threads for it to hold).
#[cfg(not(unix))]
fn thread_cpu_time() -> Duration {
    static ORIGIN: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    ORIGIN.get_or_init(std::time::Instant::now).elapsed()
}

/// Applied to **every** sanitizer fixture's output, not only the case it
/// was written for. A payload that slips past its own assertion but trips
/// one of these is still caught.
const FORBIDDEN_IN_ANY_OUTPUT: &[&str] = &[
    "<script",
    "</script",
    "javascript:",
    "onerror",
    "onload",
    "onclick",
    "onfocus",
    "onmouseover",
    "href=",
    "src=http",
    "src='http",
    "src=\"http",
    "srcset",
    "<style",
    "<iframe",
    "<object",
    "<embed",
    "<form",
    "<input",
    "<base",
    "<meta",
    "<link",
    "<svg",
    "<math",
    "<template",
    "<noscript",
    "<audio",
    "<video",
    "<source",
    "background=",
    "@import",
    "expression(",
    "url(",
    "vbscript:",
    "data:text/html",
    "<!--",
];

fn clean(input: &str) -> String {
    sanitize_message_html(input).expect("sanitize").html
}

fn assert_blanket(name: &str, out: &str) {
    let lower = out.to_ascii_lowercase();
    for bad in FORBIDDEN_IN_ANY_OUTPUT {
        assert!(
            !lower.contains(bad),
            "case `{name}`: output must not contain `{bad}`\n---\n{out}\n---"
        );
    }
}

#[test]
fn sanitizer_fixtures() {
    // (name, input, extra substrings that must not survive)
    let cases: &[(&str, &str, &[&str])] = &[
        ("script-tag", "<script>alert(1)</script>", &["alert(1)"]),
        ("img-onerror", "<img src=x onerror=alert(1)>", &["alert(1)"]),
        (
            "javascript-href",
            "<a href=\"javascript:alert(1)\">click</a>",
            &["alert(1)"],
        ),
        (
            "entity-scheme",
            "<a href=\"&#106;avascript:alert(1)\">x</a>",
            &["alert(1)"],
        ),
        (
            "newline-entity-scheme",
            "<a href=\"  &#x0A;javascript:alert(1)\">x</a>",
            &["alert(1)"],
        ),
        (
            "tab-in-scheme",
            "<a href=\"jav&#x09;ascript:alert(1)\">x</a>",
            &["alert(1)"],
        ),
        (
            "svg-namespace-confusion",
            "<svg><script>alert(1)</script></svg>",
            &["alert(1)"],
        ),
        (
            "mxss-math-mglyph",
            "<math><mtext><table><mglyph><style><!--</style><img src onerror=alert(1)>",
            &["alert(1)"],
        ),
        (
            "mxss-noscript",
            "<noscript><p title=\"</noscript><img src=x onerror=alert(1)>\">",
            &["alert(1)"],
        ),
        (
            "style-import",
            "<style>@import url(https://evil.example/x.css)</style>",
            &["evil.example"],
        ),
        (
            "style-background-url",
            "<div style=\"background:url(https://evil.example/pixel.gif)\">x</div>",
            &["evil.example"],
        ),
        (
            "style-position-overlay",
            "<div style=\"position:fixed;top:0;left:0;width:100%;height:100%;z-index:9999\">x</div>",
            &["position", "z-index", "fixed"],
        ),
        ("base-tag", "<base href=\"https://evil.example/\">", &["evil.example"]),
        (
            "meta-refresh",
            "<meta http-equiv=\"refresh\" content=\"0;url=https://evil.example\">",
            &["evil.example"],
        ),
        (
            "form-password",
            "<form action=\"https://evil.example\"><input name=p type=password></form>",
            &["evil.example"],
        ),
        (
            "iframe-object-embed",
            "<iframe src=\"https://evil.example\"></iframe><object data=\"https://evil.example\"></object><embed src=\"https://evil.example\">",
            &["evil.example"],
        ),
        (
            "img-srcset",
            "<img srcset=\"https://evil.example/a 1x, https://evil.example/b 2x\">",
            &["evil.example"],
        ),
        (
            "body-background",
            "<body background=\"https://evil.example/p.gif\">x</body>",
            &["evil.example"],
        ),
        (
            "link-stylesheet",
            "<link rel=stylesheet href=\"https://evil.example/s.css\">",
            &["evil.example"],
        ),
        (
            "input-image",
            "<input type=image src=\"https://evil.example/p.gif\">",
            &["evil.example"],
        ),
        (
            "video-poster",
            "<video poster=\"https://evil.example/p.gif\"><source src=\"https://evil.example/v\"></video>",
            &["evil.example"],
        ),
        (
            "anchor-extra-attributes",
            "<a href=\"https://ok.example\" target=\"_top\" rel=\"opener\" download=\"x.exe\">t</a>",
            &["target", "download", "_top", "opener"],
        ),
        ("nul-in-tag-name", "<scr\0ipt>alert(1)</scr\0ipt>", &[]),
        // `<![CDATA[` is a *bogus comment* in HTML content, so html5ever
        // eats `<![CDATA[<script>` as a comment and what follows becomes
        // ordinary text. `alert(1)` therefore survives as visible text —
        // which is inert, and the blanket rule (no `<script`) is the
        // assertion that matters. Asserting the text is gone would be
        // asserting the wrong thing.
        ("cdata", "<![CDATA[<script>alert(1)</script>]]>", &[]),
        (
            "template-script",
            "<template><script>alert(1)</script></template>",
            &["alert(1)"],
        ),
    ];

    for (name, input, must_not) in cases {
        let out = clean(input);
        assert_blanket(name, &out);
        let lower = out.to_ascii_lowercase();
        for bad in *must_not {
            assert!(
                !lower.contains(&bad.to_ascii_lowercase()),
                "case `{name}`: output must not contain `{bad}`\n---\n{out}\n---"
            );
        }
        // Stability: re-sanitizing must reach a fixed point and must never
        // *gain* anything. Note the fixed point is reached at the second
        // pass, not the first, and only for anchors: `data-lid` is minted
        // by this module and is deliberately not in any input allowlist, so
        // feeding our own output back strips it. Everything else is
        // idempotent at pass one. The property that matters — markup that
        // mutates into something new on re-parse (mXSS) — is what the
        // second-pass equality catches.
        let once = clean(&out);
        let twice = clean(&once);
        assert_eq!(once, twice, "case `{name}` does not reach a fixed point");
        assert_blanket(name, &once);
    }
}

/// The positive control. A filter that strips everything passes every
/// negative test and is useless, so at least one case asserts survival.
#[test]
fn a_realistic_body_survives_sanitization() {
    let input = r#"
            <div style="color:#333;font-family:Helvetica">
              <h1>Weekly digest</h1>
              <table border="0"><tr><td colspan="2" style="width:100px;color:red">Cell</td></tr></table>
              <p>Hello <strong>there</strong> — read <a href="https://news.example/story">the story</a>.</p>
              <ul><li>one</li><li>two</li></ul>
            </div>"#;
    let out = sanitize_message_html(input).unwrap();
    assert_blanket("newsletter", &out.html);
    for expected in [
        "Weekly digest",
        "<table",
        "<td",
        "colspan=\"2\"",
        "<strong>there</strong>",
        "<li>one</li>",
        "the story",
        "color:#333",
        "width:100px",
    ] {
        assert!(
            out.html.contains(expected),
            "over-stripped: expected `{expected}` in\n{}",
            out.html
        );
    }
    assert_eq!(out.links.len(), 1);
    assert_eq!(out.links[0].href, "https://news.example/story");
    assert!(out.html.contains("data-lid=\"0\""));
}

/// Case 13 of plan B §7.1: the style filter must not be a blanket strip.
#[test]
fn benign_style_declarations_survive() {
    let out = clean("<div style=\"width:100px;color:red\">x</div>");
    assert!(out.contains("width:100px"), "{out}");
    assert!(out.contains("color:red"), "{out}");
}

#[test]
fn display_values_outside_the_allowlist_are_dropped() {
    let out = clean("<div style=\"display:-webkit-box;color:red\">x</div>");
    assert!(!out.contains("webkit"), "{out}");
    assert!(out.contains("color:red"), "{out}");
    let ok = clean("<div style=\"display:block\">x</div>");
    assert!(ok.contains("display:block"), "{ok}");
}

/// html5ever's tree builder is iterative; this proves it and guards against
/// a future recursive post-pass being added above it.
/// html5ever's tree builder is iterative, so this cannot overflow — but
/// ammonia's clean is quadratic in nesting depth, so without the input
/// bound it takes minutes. Both properties are asserted: it returns, and it
/// returns *quickly*.
#[test]
fn a_hundred_thousand_unclosed_divs_returns_quickly_without_overflowing() {
    let input = "<div>".repeat(100_000);
    let started = thread_cpu_time();
    let out = sanitize_within(&input, Duration::MAX).expect("must return, not overflow");
    let spent = thread_cpu_time() - started;
    assert!(out.truncated, "the nesting cap must have fired");
    assert!(
        spent < MAX_SANITIZE,
        "took {spent:?} of CPU, which is what the input caps exist to prevent"
    );
    assert!(count_elements(&out.html) <= MAX_ELEMENTS + 1);
}

/// A flat body over the element budget is cut too, and the cut is reported.
#[test]
fn a_body_over_the_element_budget_is_truncated_and_says_so() {
    let input = "<p>x</p>".repeat(MAX_ELEMENTS);
    // Truncation, not speed, is under test: no wall-clock budget.
    let out = sanitize_within(&input, Duration::MAX).unwrap();
    assert!(out.truncated);
    assert!(count_elements(&out.html) <= MAX_ELEMENTS + 1);
}

/// The link table used to be built with a `contains` + `find` **per link**
/// over the whole fragment, i.e. O(links × bytes). Both caps are high enough
/// for that to be a hang rather than a slowdown: the body below (19 000
/// anchors, 4.5 MB — comfortably inside `MAX_ELEMENTS` and `MAX_HTML_BYTES`,
/// so nothing refuses it early) took **9.4 s in a release build** and came
/// back `Err(Timeout)`, because `MAX_SANITIZE` is only checked after the
/// fact. A timed-out body is never cached either, so every re-open paid it
/// again: a repeatable multi-second CPU burn per click, from one message.
#[test]
fn a_body_full_of_links_does_not_take_quadratic_time() {
    let pad = "x".repeat(200);
    let mut input = String::with_capacity(5 * 1024 * 1024);
    for i in 0..19_000 {
        input.push_str(&format!("<a href=\"https://e{i}.example/p\">t</a>{pad}"));
    }
    assert!(
        input.len() < MAX_HTML_BYTES,
        "the fixture must not be refused early"
    );

    let started = thread_cpu_time();
    let out = sanitize_within(&input, Duration::MAX).expect("must not time out");
    let elapsed = thread_cpu_time() - started;

    assert!(
        elapsed < MAX_SANITIZE,
        "took {elapsed:?} — the link table is quadratic again"
    );
    // And it is still correct: every row resolves to its own anchor, and
    // every surviving marker got a row. (Checked against the one-pass index
    // rather than with a `contains` per link — that spelling is the very
    // thing under test, and it made this test itself take a minute.)
    assert!(!out.links.is_empty());
    let positions = lid_positions(&out.html);
    assert_eq!(positions.len(), out.links.len(), "a marker lost its row");
    for link in &out.links {
        assert!(positions.contains_key(&link.lid), "lid {} lost", link.lid);
        assert_eq!(link.display_host, format!("e{}.example", link.lid));
        assert_eq!(link.href, format!("https://e{}.example/p", link.lid));
    }
}

#[test]
fn a_normal_body_is_not_reported_as_truncated() {
    let out = sanitize_message_html("<p>hello</p>").unwrap();
    assert!(!out.truncated);
}

#[test]
fn an_oversized_body_is_refused_with_a_typed_error() {
    let big = "a".repeat(MAX_HTML_BYTES + 1);
    assert!(matches!(
        sanitize_message_html(&big),
        Err(SanitizeError::TooLarge { .. })
    ));
}

#[test]
fn every_href_is_replaced_by_a_data_lid() {
    let out = sanitize_message_html(
        "<a href=\"https://a.example/1\">one</a><a href=\"https://b.example/2\">two</a>",
    )
    .unwrap();
    assert!(!out.html.contains("href"), "{}", out.html);
    assert!(out.html.contains("data-lid=\"0\""));
    assert!(out.html.contains("data-lid=\"1\""));
    assert_eq!(out.links.len(), 2);
    assert_eq!(out.links[1].href, "https://b.example/2");
}

#[test]
fn a_link_whose_text_names_another_host_is_flagged() {
    let out =
        sanitize_message_html("<a href=\"https://evil.example/login\">www.bank.example</a>")
            .unwrap();
    assert!(out.links[0].mismatch, "{:?}", out.links[0]);
    assert_eq!(out.links[0].display_host, "evil.example");
}

#[test]
fn the_same_registrable_domain_is_not_a_mismatch() {
    let out =
        sanitize_message_html("<a href=\"https://bank.example/y\">https://bank.example/x</a>")
            .unwrap();
    assert!(!out.links[0].mismatch, "{:?}", out.links[0]);
}

#[test]
fn a_backslash_link_is_labelled_with_the_host_a_browser_visits() {
    // A browser reads `\\` as `/`: this goes to evil.example, path
    // `/@bank.example/login`, and that is the host the user is shown.
    let link = link_info(0, "https://evil.example\\@bank.example/login", "Your bank");
    assert_eq!(link.display_host, "evil.example");
    // …and the text claiming the other site still flags it.
    assert!(link_info(0, "https://evil.example\\@bank.example/login", "bank.example").mismatch);
}

#[test]
fn any_host_the_link_text_names_counts_not_only_the_first_word() {
    assert!(link_info(0, "https://evil.example/", "Sign in to paypal.com").mismatch);
    assert!(!link_info(0, "https://www.paypal.com/", "Sign in to paypal.com").mismatch);
    // Ordinary prose with dots in it is not a claimed site.
    assert!(!link_info(0, "https://shop.example/", "Download report.pdf, e.g. 3.14").mismatch);
}

#[test]
fn an_internationalized_host_is_shown_in_both_forms() {
    let link = link_info(0, "https://xn--pypal-4ve.com/", "pay");
    assert!(link.display_host.contains("xn--pypal-4ve.com"), "{}", link.display_host);
    assert_ne!(link.display_host, "xn--pypal-4ve.com");
}

#[test]
fn a_data_lid_spelled_out_in_text_is_not_a_link_marker() {
    let html = r#"<p>data-lid="0" decoy</p><a style="x" data-lid="0">real text</a>"#;
    let at = lid_positions(html)[&0];
    assert_eq!(anchor_text_at(html, at), "real text");
}

#[test]
fn userinfo_in_the_url_is_always_a_mismatch() {
    let out =
        sanitize_message_html("<a href=\"https://bank.example@evil.example/login\">go</a>")
            .unwrap();
    assert!(out.links[0].mismatch);
    assert_eq!(out.links[0].display_host, "evil.example");
}

#[test]
fn a_non_web_scheme_carries_a_warning() {
    let out = sanitize_message_html("<a href=\"ftp://files.example/x\">f</a>").unwrap();
    assert_eq!(out.links[0].scheme_warning.as_deref(), Some("ftp"));
    let ok = sanitize_message_html("<a href=\"https://ok.example/\">o</a>").unwrap();
    assert!(ok.links[0].scheme_warning.is_none());
    let mail = sanitize_message_html("<a href=\"mailto:a@example.com\">m</a>").unwrap();
    assert!(mail.links[0].scheme_warning.is_none());
}

/// `javascript:`/`data:`/`file:` anchors lose the attribute before our
/// filter ever sees them, so they get no table row and therefore no
/// clickable affordance at all.
#[test]
fn a_dangerous_scheme_never_reaches_the_link_table() {
    for url in [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "file:///etc/passwd",
        "vbscript:msgbox(1)",
    ] {
        let out = sanitize_message_html(&format!("<a href=\"{url}\">x</a>")).unwrap();
        assert!(out.links.is_empty(), "{url} produced {:?}", out.links);
        assert!(!out.html.contains("data-lid"), "{url}: {}", out.html);
    }
}

/// html5ever serializes attributes in **source** order, so a real-world
/// `<a style="…" href="…">` puts `href` second. The rename must still fire:
/// a surviving `href=` trips the frontend's `bodyLooksUnsafe` tripwire and
/// the WHOLE message renders as the "unsafe body" error card, while the link
/// itself gets no `data-lid` and disappears from the link panel.
#[test]
fn an_href_that_is_not_the_first_attribute_is_still_renamed() {
    for input in [
        "<a style=\"color:red\" href=\"https://ok.example/1\">t</a>",
        "<a dir=\"ltr\" href=\"https://ok.example/1\">t</a>",
        "<a href=\"https://ok.example/1\" style=\"color:red\">t</a>",
    ] {
        let out = sanitize_message_html(input).unwrap();
        assert!(!out.html.contains("href"), "{input} → {}", out.html);
        assert!(
            out.html.contains("data-lid=\"0\""),
            "{input} → {}",
            out.html
        );
        // Without the class the frame's `.mail-link` rule matches nothing
        // and a link renders as indistinguishable plain text.
        assert!(
            out.html.contains("class=\"mail-link\""),
            "{input} → {}",
            out.html
        );
        assert_eq!(out.links.len(), 1, "{input} → {:?}", out.links);
    }
}

/// The mismatch check reads the anchor's display text out of the serialized
/// output. An anchor with a second attribute must not silently yield an
/// empty text — that would turn phishing detection off for every styled
/// link, which is nearly all of them in real HTML mail.
#[test]
fn a_styled_anchor_is_still_checked_for_a_host_mismatch() {
    for input in [
        "<a href=\"https://evil.example/login\" style=\"color:#06c\">www.bank.example</a>",
        "<a style=\"color:#06c\" href=\"https://evil.example/login\">www.bank.example</a>",
        "<a href=\"https://evil.example/login\" dir=\"ltr\">www.bank.example</a>",
    ] {
        let out = sanitize_message_html(input).unwrap();
        assert_eq!(out.links.len(), 1, "{input}");
        assert!(out.links[0].mismatch, "{input} → {:?}", out.links[0]);
    }
}

#[test]
fn remote_references_are_counted_for_the_banner() {
    let out = sanitize_message_html(
        "<img src=\"https://tracker.example/1.gif\"><img src='http://tracker.example/2.gif'>",
    )
    .unwrap();
    assert_eq!(out.remote_refs, 2);
    assert!(!out.html.contains("tracker.example"));
}

#[test]
fn plain_text_is_escaped_not_parsed() {
    let out = plain_text_to_html("<script>alert(1)</script> & <b>x</b>");
    assert!(!out.contains("<script"));
    assert!(out.contains("&lt;script&gt;"));
    assert!(out.contains("&amp;"));
}

// ── sanitize_attachment_name ────────────────────────────────────────────

#[test]
fn attachment_name_table() {
    let cases: &[(&str, &str)] = &[
        ("report.pdf", "report.pdf"),
        ("../../etc/passwd", "passwd"),
        ("..\\..\\Windows\\System32\\evil.exe", "evil.exe"),
        ("/absolute/path/x.txt", "x.txt"),
        ("C:\\Users\\x\\y.txt", "y.txt"),
        ("file.txt:hidden", "file.txt"),
        ("CON", "_CON"),
        ("con.txt", "_con.txt"),
        ("COM1.log", "_COM1.log"),
        ("AUX ", "_AUX"),
        (".bashrc", "_.bashrc"),
        ("-rf", "_-rf"),
        ("--force.txt", "_--force.txt"),
        ("a\u{0000}b.txt", "ab.txt"),
        ("x\u{007F}\u{0009}y.txt", "xy.txt"),
        ("\"quoted\"<>|?*.txt", "_quoted______.txt"),
        ("trailing...", "trailing"),
        ("trailing.  ", "trailing"),
        ("", "attachment"),
        (".", "attachment"),
        ("..", "attachment"),
        ("   ", "attachment"),
    ];
    for (input, expected) in cases {
        let got = sanitize_attachment_name(input);
        assert_eq!(
            got.value, *expected,
            "input {input:?} → {:?}, expected {expected:?}",
            got.value
        );
    }
}

#[test]
fn an_unchanged_name_reports_changed_false() {
    let got = sanitize_attachment_name("report.pdf");
    assert!(!got.changed);
    assert!(got.reason.is_none());
}

/// `invoice\u{202E}gnp.exe` renders as `invoicexe.png`. The override must
/// not survive, and the result must still end in the real extension.
#[test]
fn the_rtl_override_disguise_is_defused() {
    let got = sanitize_attachment_name("invoice\u{202E}gnp.exe");
    assert!(!got.value.contains('\u{202E}'));
    assert!(!got.value.ends_with(".png"), "{}", got.value);
    assert!(got.value.ends_with(".exe"), "{}", got.value);
    assert!(got.changed);
}

#[test]
fn a_name_of_only_bidi_controls_becomes_attachment() {
    let got = sanitize_attachment_name("\u{200E}\u{200F}\u{202A}\u{2066}");
    assert_eq!(got.value, "attachment");
}

#[test]
fn long_names_are_truncated_on_a_char_boundary_keeping_the_extension() {
    let ascii = format!("{}.pdf", "a".repeat(500));
    let got = sanitize_attachment_name(&ascii);
    assert!(got.value.len() <= MAX_NAME_BYTES, "{}", got.value.len());
    assert!(got.value.ends_with(".pdf"));

    let wide = format!("{}.pdf", "é".repeat(300));
    let got = sanitize_attachment_name(&wide);
    assert!(got.value.len() <= MAX_NAME_BYTES, "{}", got.value.len());
    assert!(got.value.ends_with(".pdf"));
    // Valid UTF-8 by construction in Rust, but assert the boundary logic
    // did not leave a replacement char behind.
    assert!(!got.value.contains('\u{FFFD}'));
}

/// Property test: whatever bytes a sender sends, the output is always
/// non-empty, separator-free, control-free, bounded, and not a device name.
#[test]
fn sanitize_attachment_name_is_total() {
    let mut seed: u64 = 0x5EED_1234_ABCD_0001;
    for _ in 0..10_000 {
        let mut bytes = Vec::new();
        let len = {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            (seed >> 33) as usize % 64
        };
        for _ in 0..len {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            bytes.push((seed >> 24) as u8);
        }
        let input = String::from_utf8_lossy(&bytes);
        let got = sanitize_attachment_name(&input);
        assert!(!got.value.is_empty());
        assert!(!got.value.contains('/'), "{:?}", got.value);
        assert!(!got.value.contains('\\'), "{:?}", got.value);
        assert!(!got.value.chars().any(|c| c.is_control()));
        assert!(!got.value.chars().any(is_format_char));
        assert!(got.value.len() <= MAX_NAME_BYTES);
        let stem = got.value.split('.').next().unwrap_or("");
        assert!(
            !RESERVED_NAMES.iter().any(|r| r.eq_ignore_ascii_case(stem)),
            "{:?} is a reserved device name",
            got.value
        );
    }
}

/// A change to the allowlists without a `SANITIZER_VERSION` bump would keep
/// serving bodies cleaned by the old rules out of `bodies_cache`.
#[test]
fn sanitizer_version_matches_the_builder_configuration() {
    // A cheap structural fingerprint: if you changed any list below, bump
    // SANITIZER_VERSION and update this number.
    let fingerprint = ALLOWED_TAGS.len()
        + CLEAN_CONTENT_TAGS.len() * 100
        + ALLOWED_STYLE_PROPERTIES.len() * 10_000
        + BANNED_ATTRIBUTES.len() * 1_000_000;
    assert_eq!(
        fingerprint, 14_431_054,
        "you changed the sanitizer's configuration; bump SANITIZER_VERSION \
             (so cached bodies are re-sanitized) and update this fingerprint"
    );
    // Bumped to 2 for the two `mail_engine` body-pipeline fixes (UTF-7
    // label coverage, `text/plain` never offered as HTML) — the cache
    // stores their output, so without a bump a body parsed under the old
    // rules would keep being served. Bumped to 3 for the link table
    // (browser-parsed hosts, every host in the text, both IDN forms,
    // `data-lid` only inside tags) and crypto-bearing bodies leaving the
    // cache.
    assert_eq!(SANITIZER_VERSION, 3);
}
