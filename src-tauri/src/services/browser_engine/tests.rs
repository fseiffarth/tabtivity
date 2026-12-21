use super::*;

fn u(s: &str) -> Url {
    Url::parse(s).unwrap()
}

// ── Quarantine ──────────────────────────────────────────────────────────

/// The property the whole download boundary rests on: whatever the page
/// calls the file, the bytes land under the directory **we** chose.
#[test]
fn a_staged_download_can_never_escape_the_quarantine_root() {
    let root = Path::new(concat!("/var/state/", crate::app_slug!(), "/browser/quarantine"));
    let hostile = [
        "../../etc/passwd",
        "..\\..\\windows\\system32\\cmd.exe",
        "/etc/shadow",
        "C:\\Windows\\evil.exe",
        "....//....//x",
        "%2e%2e%2fetc%2fpasswd",
        "a/../../..",
        "..",
        ".",
        "",
        "\u{202E}gnp.exe",
        "con",
        "-rf",
        &"x".repeat(500),
    ];
    for (i, name) in hostile.iter().enumerate() {
        let dest = quarantine_dest(root, &format!("tok{i}"), name);
        assert!(
            dest.starts_with(root),
            "`{name}` escaped the root: {dest:?}"
        );
        assert!(
            !dest
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir)),
            "`{name}` produced a `..` component: {dest:?}"
        );
        // Root + token + name, and nothing else.
        assert_eq!(dest.components().count(), root.components().count() + 2);
    }
}

/// A token from anywhere but our own minting must not be able to address a
/// sibling directory either.
#[test]
fn a_hostile_token_cannot_redirect_the_staging_directory() {
    let root = Path::new("/tmp/q");
    for token in ["../..", "/etc", "a/b", "..", ""] {
        let dest = quarantine_dest(root, token, "file.bin");
        assert!(dest.starts_with(root), "{token} -> {dest:?}");
        assert_eq!(dest.components().count(), root.components().count() + 2);
    }
}

#[test]
fn download_names_come_from_the_url_and_never_invent_an_extension() {
    assert_eq!(
        download_name_for(&u("https://example.com/a/report.pdf")),
        "report.pdf"
    );
    // No extension in, no extension out. A guessed `.exe` is not harmless.
    let n = download_name_for(&u("https://example.com/a/blob"));
    assert_eq!(n, "blob");
    assert!(!n.contains('.'));
    // Percent-encoded traversal is decoded *before* sanitizing, which is
    // the whole reason the order matters.
    assert_eq!(
        download_name_for(&u("https://example.com/%2e%2e%2f%2e%2e%2fetc%2fpasswd")),
        "passwd"
    );
    for empty in [
        "https://example.com/",
        "https://example.com",
        "https://example.com/a/",
    ] {
        let n = download_name_for(&u(empty));
        assert!(!n.is_empty(), "{empty}");
        assert!(!n.contains('/'), "{empty} -> {n}");
    }
}

#[test]
fn the_quarantine_directory_is_machine_state_and_not_a_project() {
    let root = quarantine_root();
    assert!(root.starts_with(storage::state_dir()));
    assert!(root.ends_with("quarantine"));
    assert!(browser_dir().ends_with("browser"));
}

#[test]
fn sweeping_leaves_an_empty_private_directory() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("quarantine");
    std::fs::create_dir_all(root.join("old-download")).unwrap();
    std::fs::write(root.join("old-download").join("x.bin"), b"stale").unwrap();
    sweep_quarantine_at(&root).unwrap();
    assert!(root.is_dir());
    assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&root).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700, "quarantine must be owner-only");
    }
}

#[cfg(unix)]
#[test]
fn hardening_a_staged_file_removes_every_execute_bit() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let f = tmp.path().join("installer");
    std::fs::write(&f, b"#!/bin/sh\necho hi\n").unwrap();
    std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o755)).unwrap();
    harden_staged_file(&f).unwrap();
    let mode = std::fs::metadata(&f).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);
    assert_eq!(mode & 0o111, 0, "no execute bit may survive");
}

// ── Classification ──────────────────────────────────────────────────────

#[test]
fn executable_content_is_flagged_whatever_it_is_called() {
    for (magic, label) in [
        (&b"MZ\x90\x00"[..], "PE"),
        (&b"\x7fELF\x02\x01"[..], "ELF"),
        (&b"#!/bin/sh\n"[..], "shebang"),
        (&[0xCF, 0xFA, 0xED, 0xFE][..], "Mach-O"),
    ] {
        assert_eq!(
            classify(magic, "holiday-photos.jpg"),
            Classification::IsAProgram,
            "{label} must be flagged even when named .jpg"
        );
    }
}

#[test]
fn a_double_extension_program_is_flagged_on_its_name_alone() {
    assert_eq!(
        classify(b"harmless bytes", "invoice.pdf.exe"),
        Classification::IsAProgram
    );
    assert_eq!(
        classify(b"harmless", "setup.msi"),
        Classification::IsAProgram
    );
    assert_eq!(classify(b"harmless", "run.sh"), Classification::IsAProgram);
}

#[test]
fn a_type_mismatch_is_reported_but_a_plain_document_is_not() {
    // A PDF name over ZIP bytes.
    let zip = b"PK\x03\x04\x14\x00\x00\x00\x08\x00";
    assert_eq!(classify(zip, "report.pdf"), Classification::TypeMismatch);
    // A PDF name over PDF bytes.
    assert_eq!(classify(b"%PDF-1.7\n", "report.pdf"), Classification::Ok);
    // `infer` knows no text formats; a plain `.txt` must not read as a
    // mismatch just because nothing sniffed.
    assert_eq!(classify(b"hello world", "notes.txt"), Classification::Ok);
    assert_eq!(classify(b"", "notes.txt"), Classification::Ok);
}

#[test]
fn classification_never_panics_on_short_or_empty_input() {
    for head in [&b""[..], b"M", b"#", b"\x7f", b"PK"] {
        let _ = classify(head, "x");
        let _ = classify(head, "");
        let _ = sniffs_as_executable(head);
    }
}

// ── Labels ──────────────────────────────────────────────────────────────

#[test]
fn live_labels_are_validated_and_carry_the_capability_prefix() {
    assert!(valid_live_label("browser-0"));
    assert!(valid_live_label("browser-a1_b-2"));
    assert!(!valid_live_label("browser-"));
    assert!(!valid_live_label("main"));
    assert!(!valid_live_label("present-x"));
    assert!(!valid_live_label("detached-x"));
    assert!(!valid_live_label("browser-../../etc"));
    assert!(!valid_live_label("browser-x?y=1"));
    assert!(!valid_live_label(&format!("browser-{}", "x".repeat(80))));
    assert!(valid_live_label(&next_live_label()));
}

// ── The live window's navigation policy ─────────────────────────────────

fn rec(on: &str) -> LiveRecord {
    let url = u(on);
    let mut approved = HashSet::new();
    if let Some(h) = url.host_str() {
        approved.insert(h.to_string());
    }
    LiveRecord {
        label: "browser-0".into(),
        url,
        title: String::new(),
        approved_hosts: approved,
    }
}

#[test]
fn a_live_window_may_not_navigate_to_the_app_origin() {
    let r = rec("https://example.com/");
    assert_eq!(
        live_navigation_allowed(&r, &u("http://localhost:1420/")),
        Err("app-origin".into())
    );
    assert_eq!(
        live_navigation_allowed(&r, &u("file:///etc/passwd")),
        Err("scheme:file".into())
    );
}

/// The compensating control for having no sub-resource filter: a page may
/// not *navigate* to a private address it was not opened on, so it cannot
/// turn itself into a local origin. It can still `fetch()` one — that gap is
/// disclosed in this module's header and is not fixable from app code.
#[test]
fn a_page_cannot_walk_itself_onto_a_private_address() {
    let r = rec("https://example.com/");
    assert_eq!(
        live_navigation_allowed(&r, &u("http://192.168.1.1/")), // privacy-check: ok — address literal in an SSRF test/rule
        Err("private-network".into())
    );
    assert_eq!(
        live_navigation_allowed(&r, &u("http://169.254.169.254/latest/meta-data/")),
        Err("link-local".into())
    );
    assert_eq!(
        live_navigation_allowed(&r, &u("http://127.0.0.1:11434/")),
        Err("loopback".into())
    );
}

/// …but a window the user deliberately opened *on* a dev server keeps
/// working, including its own internal links.
#[test]
fn a_window_opened_on_a_private_host_may_browse_that_host() {
    let r = rec("http://127.0.0.1:3000/");
    assert!(live_navigation_allowed(&r, &u("http://127.0.0.1:3000/docs")).is_ok());
    assert!(live_navigation_allowed(&r, &u("http://127.0.0.1:8080/other")).is_ok());
    // A different private host is still a new decision.
    assert_eq!(
        live_navigation_allowed(&r, &u("http://192.168.1.1/")), // privacy-check: ok — address literal in an SSRF test/rule
        Err("private-network".into())
    );
}

#[test]
fn a_live_window_may_not_be_walked_from_https_down_to_http() {
    let r = rec("https://example.com/a");
    assert_eq!(
        live_navigation_allowed(&r, &u("http://example.com/b")),
        Err("downgrade".into())
    );
}

// ── Reader hops ─────────────────────────────────────────────────────────

/// A markdown image URL is the document's choice, not the user's: even hop
/// 0 may not reach this machine or its network, and only https passes.
#[test]
fn a_document_image_is_judged_like_a_server_chosen_hop() {
    let doc = FetchOrigin::Document;
    assert!(hop_allowed(&u("https://img.shields.io/badge/x.svg"), None, 0, doc).is_ok());
    assert_eq!(
        hop_allowed(&u("https://127.0.0.1/x.png"), None, 0, doc),
        Err("loopback".into())
    );
    assert_eq!(
        hop_allowed(&u("https://169.254.169.254/x.png"), None, 0, doc),
        Err("link-local".into())
    );
    assert_eq!(
        hop_allowed(&u("http://example.com/x.png"), None, 0, doc),
        Err("scheme:http".into())
    );
    assert_eq!(
        hop_allowed(&u("https://169.254.169.254/x.png"), Some(&u("https://example.com/")), 1, doc),
        Err("redirect-to-link-local".into())
    );
    // The user-typed reader path keeps its hop-0 allowance.
    assert!(hop_allowed(&u("http://127.0.0.1:3000/"), None, 0, FetchOrigin::User).is_ok());
}

#[test]
fn a_document_image_must_arrive_as_an_image_type() {
    assert_eq!(
        document_image_mime("image/svg+xml; charset=utf-8"),
        Some("image/svg+xml")
    );
    assert_eq!(document_image_mime("IMAGE/PNG"), Some("image/png"));
    assert_eq!(document_image_mime("text/html"), None);
    assert_eq!(document_image_mime(""), None);
}

/// Hop 0 is the user's choice; every later hop is the server's. That
/// distinction is the entire SSRF defence for a backend fetch.
#[test]
fn a_redirect_may_not_steer_a_reader_fetch_into_the_private_network() {
    assert!(reader_hop_allowed(&u("http://127.0.0.1:3000/"), None, 0).is_ok());
    assert!(reader_hop_allowed(&u("http://192.168.1.5/"), None, 0).is_ok()); // privacy-check: ok — address literal in an SSRF test/rule
    assert_eq!(
        reader_hop_allowed(
            &u("http://169.254.169.254/latest/meta-data/"),
            Some(&u("https://example.com/")),
            1
        ),
        Err("redirect-to-link-local".into())
    );
    assert_eq!(
        reader_hop_allowed(&u("http://127.0.0.1/"), Some(&u("https://example.com/")), 1),
        Err("redirect-to-loopback".into())
    );
    assert_eq!(
        reader_hop_allowed(&u("http://10.0.0.5/"), Some(&u("https://example.com/")), 2), // privacy-check: ok — address literal in an SSRF test/rule
        Err("redirect-to-private-network".into())
    );
}

#[test]
fn a_reader_fetch_refuses_every_non_web_scheme_and_the_app_origin() {
    assert_eq!(
        reader_hop_allowed(&u("file:///etc/passwd"), None, 0),
        Err("scheme:file".into())
    );
    assert_eq!(
        reader_hop_allowed(&u("http://localhost:1420/"), None, 0),
        Err("app-origin".into())
    );
    assert_eq!(
        reader_hop_allowed(&u("http://ipc.localhost/"), None, 0),
        Err("app-origin".into())
    );
}

// Both operands are consts; pinning their *relation* is the test.
#[allow(clippy::assertions_on_constants)]
#[test]
fn a_reader_chain_is_capped_far_below_the_browsers_own_limit() {
    assert!(MAX_READER_REDIRECTS < web_safety::MAX_REDIRECTS);
    assert_eq!(
        reader_hop_allowed(
            &u("https://example.com/"),
            Some(&u("https://example.com/")),
            MAX_READER_REDIRECTS + 1
        ),
        Err("redirect-loop".into())
    );
}

// ── Decoding / titles ───────────────────────────────────────────────────

#[test]
fn the_charset_comes_from_the_header_then_the_meta_then_utf8() {
    // Windows-1252 `é` is a single 0xE9 byte, which is not valid UTF-8.
    let latin = b"<p>caf\xe9</p>";
    assert!(decode_body(latin, "text/html; charset=windows-1252").contains("café"));
    let meta = b"<meta charset=\"windows-1252\"><p>caf\xe9</p>";
    assert!(decode_body(meta, "text/html").contains("café"));
    assert_eq!(decode_body(b"<p>ok</p>", "text/html"), "<p>ok</p>");
}

#[test]
fn a_title_is_read_before_sanitizing_and_stripped_of_format_controls() {
    assert_eq!(
        extract_title("<html><head><title>Hello &amp; welcome</title>"),
        "Hello & welcome"
    );
    let hostile = "<title>example.com \u{202E} Secure</title>";
    let t = extract_title(hostile);
    assert!(!t.contains('\u{202E}'), "{t}");
    // No title, an unterminated title, and an empty document are all fine.
    assert_eq!(extract_title("<html><body>x"), "");
    assert_eq!(extract_title(""), "");
    assert!(extract_title("<title>unterminated").len() <= MAX_TITLE_CHARS);
    assert!(
        extract_title(&format!("<title>{}</title>", "x".repeat(9999)))
            .chars()
            .count()
            <= MAX_TITLE_CHARS
    );
}

#[test]
fn only_document_content_types_are_readable() {
    assert_eq!(
        readable_content_type("text/html; charset=utf-8"),
        Some(true)
    );
    assert_eq!(readable_content_type("TEXT/HTML"), Some(true));
    assert_eq!(readable_content_type("text/plain"), Some(false));
    assert_eq!(readable_content_type("application/pdf"), None);
    assert_eq!(readable_content_type("application/octet-stream"), None);
    assert_eq!(readable_content_type("image/png"), None);
}

/// `rustls-no-provider` means the client takes the process default, and
/// rustls PANICS (not errors) when none is installed. Without this test the
/// first sign of that would be a crash on a user's machine the first time
/// they opened a reader tab.
#[test]
fn the_reader_client_builds_with_a_crypto_provider_installed() {
    assert!(reader_client(None, FetchOrigin::User).is_ok());
    // Twice, because the install is idempotent and a second reader tab must
    // not be the thing that panics.
    assert!(reader_client(None, FetchOrigin::User).is_ok());
    // And with a pin, which is the shape every real fetch uses.
    let pin = (
        "example.com".to_string(),
        vec![SocketAddr::from(([203, 0, 113, 10], 443))],
    );
    assert!(reader_client(Some(&pin), FetchOrigin::Agent).is_ok());
}

/// Decision 15 and D12 (gap 63): only a URL the user typed on this machine
/// uses `HTTP(S)_PROXY`; a proxy would resolve a model's, a document's or a
/// remote client's name past the address check and the pin. `Client`'s
/// `Debug` lists the proxies it holds, so the built clients are inspected,
/// not just the choice function.
#[test]
fn only_the_users_own_client_uses_the_environments_proxy() {
    assert!(honours_proxy_env(FetchOrigin::User));
    for origin in [FetchOrigin::Agent, FetchOrigin::Document, FetchOrigin::Client] {
        assert!(!honours_proxy_env(origin), "{origin:?}");
    }
    // No env var is set here (process env is shared with parallel tests):
    // a default reqwest client always holds the system-proxy matcher, which
    // is what lists under `proxies`, while `.no_proxy()` drops it.
    let held = |origin| format!("{:?}", reader_client(None, origin).unwrap()).contains("proxies");
    let held_by = [FetchOrigin::User, FetchOrigin::Agent, FetchOrigin::Document, FetchOrigin::Client].map(held);
    assert_eq!(held_by, [true, false, false, false], "user, agent, document, client");
}

/// On a server a client's reader/ICS hop 0 is judged like a document's
/// address-wise (it must not aim the server at its own network), yet `http`
/// stays allowed and a desktop's own typed URL keeps its hop-0 allowance.
#[test]
fn a_clients_first_hop_on_a_server_may_not_reach_the_servers_network() {
    let client = FetchOrigin::Client;
    assert_eq!(hop_allowed(&u("http://127.0.0.1:3000/"), None, 0, client), Err("loopback".into()));
    assert_eq!(hop_allowed(&u("https://169.254.169.254/"), None, 0, client), Err("link-local".into()));
    assert_eq!(hop_allowed(&u("http://192.168.1.5/"), None, 0, client), Err("private-network".into())); // privacy-check: ok — address literal in an SSRF test/rule
    assert!(hop_allowed(&u("http://example.com/feed.ics"), None, 0, client).is_ok());
    assert_eq!(
        hop_allowed(&u("http://127.0.0.1/"), Some(&u("https://example.com/")), 1, client),
        Err("redirect-to-loopback".into())
    );
    let public = [SocketAddr::from(([203, 0, 113, 10], 443))];
    let private = [SocketAddr::from(([10, 0, 0, 1], 443))];
    assert!(judge_resolved_with(&public, 0, client, |_| false).is_ok());
    assert!(judge_resolved_with(&private, 0, client, |_| false).is_err());
    assert!(judge_resolved_with(&public, 0, client, |_| true).is_err(), "the server's own address");
    assert!(judge_resolved_with(&private, 0, FetchOrigin::User, |_| true).is_ok());
    assert_eq!(user_origin(), FetchOrigin::User, "a desktop test process is not a server");
}

/// The address half of disclosed gap (c). These are the judgements
/// `resolve_hop` makes on whatever the resolver hands back — the part
/// `reader_hop_allowed` structurally cannot make, since it never resolves.
///
/// No DNS is performed here: resolution is the network's job and a test that
/// needed it would be a test that fails on a train. What is pinned is the
/// decision *given* an address, which is the part that was missing.
#[test]
fn a_resolved_address_inside_the_machine_is_not_globally_routable() {
    use std::net::{Ipv4Addr, Ipv6Addr};

    // Every spelling of "this machine" a resolver can produce.
    for ip in [
        IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)),
        IpAddr::V4(Ipv4Addr::new(127, 9, 9, 9)),
        IpAddr::V6(Ipv6Addr::LOCALHOST),
        // The one that defeats a naive check: IPv4-mapped IPv6.
        IpAddr::V6("::ffff:127.0.0.1".parse::<Ipv6Addr>().unwrap()),
    ] {
        assert!(!address_is_global(ip), "{ip} must not be treated as public");
        assert_eq!(reach_reason(ip), ConfirmReason::Loopback, "{ip}");
    }

    // The cloud metadata address, which is the whole point of the rule.
    let meta = IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254));
    assert!(!address_is_global(meta));
    assert_eq!(reach_reason(meta), ConfirmReason::LinkLocal);
    assert_eq!(
        format!("redirect-to-{}", reach_reason(meta).token()),
        "redirect-to-link-local",
        "the message must stay inside the vocabulary the frontend translates"
    );

    // Private networks — including the one an OpenVPN tunnel typically joins.
    for ip in [
        IpAddr::V4(Ipv4Addr::new(10, 0, 0, 5)),
        IpAddr::V4(Ipv4Addr::new(172, 16, 0, 1)),
        IpAddr::V4(Ipv4Addr::new(192, 168, 1, 1)),
        IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1)),
        IpAddr::V6("fd00::1".parse::<Ipv6Addr>().unwrap()),
    ] {
        assert!(!address_is_global(ip), "{ip} must not be treated as public");
    }

    // Positive control: the rule must not swallow the public internet.
    for ip in [
        IpAddr::V4(Ipv4Addr::new(203, 0, 113, 10)),
        IpAddr::V6("2001:db8::1".parse::<Ipv6Addr>().unwrap()),
    ] {
        assert!(
            address_is_global(ip),
            "{ip} is public and must stay reachable"
        );
    }
}

#[test]
fn a_transport_error_does_not_echo_the_url_back_into_the_ui() {
    let msg = tidy_transport_error(
        "error sending request for url (https://evil.example/\u{202E}x): connection refused",
    );
    assert!(!msg.contains("evil.example"), "{msg}");
    assert!(!msg.contains('\u{202E}'), "{msg}");
    assert!(msg.contains("connection refused"), "{msg}");
}

// ── The assistant's web fetch ───────────────────────────────────────────

/// Hop 0 of an agent fetch is judged like a later hop: every address form
/// of this machine and its network is refused before a socket opens.
#[test]
fn an_agent_fetch_refuses_every_non_public_literal_on_hop_zero() {
    let agent = FetchOrigin::Agent;
    for (url, reason) in [
        ("http://127.0.0.1/", "loopback"),
        ("http://127.1/", "loopback"),
        ("http://localhost:8742/", "loopback"),
        ("http://[::1]/", "loopback"),
        ("http://0.0.0.0/", "loopback"), // privacy-check: ok — address literal in an SSRF test/rule
        ("http://10.1.2.3/", "private-network"), // privacy-check: ok — address literal in an SSRF test/rule
        ("http://172.16.0.1/", "private-network"), // privacy-check: ok — address literal in an SSRF test/rule
        ("http://192.168.1.1/", "private-network"), // privacy-check: ok — address literal in an SSRF test/rule
        ("http://100.64.0.1/", "private-network"), // privacy-check: ok — address literal in an SSRF test/rule
        ("http://169.254.169.254/latest/meta-data/", "link-local"),
        ("http://[fe80::1]/", "link-local"),
        ("http://[fd12:3456::1]/", "private-network"),
        ("http://[::ffff:192.168.1.1]/", "private-network"), // privacy-check: ok — address literal in an SSRF test/rule
        ("http://[::ffff:127.0.0.1]/", "loopback"),
        ("http://[64:ff9b::c0a8:101]/", "private-network"),
        ("http://[64:ff9b::7f00:1]/", "loopback"),
        ("http://[2002:a00:1::1]/", "private-network"),
        ("http://[2002:7f00:1::]/", "loopback"),
        ("http://router.local/", "internal-name"),
        ("http://2130706433/", "loopback"),
    ] {
        assert_eq!(hop_allowed(&u(url), None, 0, agent), Err(reason.to_string()), "{url}");
    }
}

#[test]
fn an_agent_fetch_allows_http_and_https_only_and_no_userinfo() {
    let agent = FetchOrigin::Agent;
    assert!(hop_allowed(&u("http://example.com/a"), None, 0, agent).is_ok(), "http is allowed");
    assert!(hop_allowed(&u("https://example.com/a"), None, 0, agent).is_ok());
    for scheme in ["file:///etc/passwd", "ftp://example.com/x", "data:text/html,x", "javascript:1", "gopher://example.com/"] {
        assert!(hop_allowed(&u(scheme), None, 0, agent).is_err(), "{scheme}");
    }
    for url in ["https://user@example.com/", "https://user:pw@example.com/", "http://:pw@example.com/"] {
        assert_eq!(hop_allowed(&u(url), None, 0, agent), Err(AGENT_USERINFO.into()), "{url}");
    }
    // The same rule on a redirect's target.
    assert_eq!(
        hop_allowed(&u("https://a:b@example.org/"), Some(&u("https://example.com/")), 1, agent),
        Err(AGENT_USERINFO.into())
    );
    assert_eq!(
        hop_allowed(&u("http://192.168.0.1/"), Some(&u("https://example.com/")), 1, agent), // privacy-check: ok — address literal in an SSRF test/rule
        Err("redirect-to-private-network".into())
    );
    // The other origins keep their rules: a typed URL may carry userinfo
    // (the readout strips it) and still reaches loopback on hop 0.
    assert!(hop_allowed(&u("https://user@example.com/"), None, 0, FetchOrigin::User).is_ok());
    assert!(hop_allowed(&u("http://127.0.0.1:3000/"), None, 0, FetchOrigin::User).is_ok());
    assert_eq!(hop_allowed(&u("http://example.com/"), None, 0, FetchOrigin::Document), Err("scheme:http".into()));
}

#[test]
fn an_agent_fetch_stops_after_three_redirects() {
    let agent = FetchOrigin::Agent;
    let from = u("https://example.com/");
    assert!(hop_allowed(&u("https://example.org/"), Some(&from), MAX_READER_REDIRECTS, agent).is_ok());
    assert_eq!(
        hop_allowed(&u("https://example.org/"), Some(&from), MAX_READER_REDIRECTS + 1, agent),
        Err("redirect-loop".into())
    );
}

/// A name with one public and one private answer is refused whole, on hop
/// 0 of an agent fetch and on any later hop; the user's own typed URL
/// keeps its hop-0 allowance.
#[test]
fn a_dns_answer_mixing_public_and_private_addresses_is_refused() {
    let sock = |ip: &str| SocketAddr::new(ip.parse().unwrap(), 443);
    let public = [sock("93.184.216.34"), sock("2606:2800:220:1::1")]; // privacy-check: ok — address literal in an SSRF test/rule
    assert_eq!(judge_resolved(&public, 0, FetchOrigin::Agent), Ok(()));
    for private in ["127.0.0.1", "10.0.0.7", "192.168.1.1", "169.254.169.254", "100.64.0.9", "fd00::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:c0a8:101::"] { // privacy-check: ok — address literal in an SSRF test/rule
        let mixed = [public[0], sock(private), public[1]];
        assert!(judge_resolved(&mixed, 0, FetchOrigin::Agent).is_err(), "{private}");
        assert!(judge_resolved(&mixed, 1, FetchOrigin::Agent).unwrap_err().starts_with("redirect-to-"), "{private}");
        assert!(judge_resolved(&mixed, 0, FetchOrigin::Document).is_err(), "{private}");
        assert_eq!(judge_resolved(&mixed, 0, FetchOrigin::User), Ok(()), "{private}: hop 0 of a typed URL");
    }
}

/// A public-range address can still be this machine's own (its public IP,
/// its global IPv6): the packet is delivered locally, to every wildcard
/// listener. The model-chosen hops refuse such an address; the user's
/// own typed first hop keeps its allowance.
#[test]
fn a_public_range_address_that_is_this_machines_own_is_refused() {
    let sock = |ip: &str| SocketAddr::new(ip.parse().unwrap(), 8080);
    let own = |ip: IpAddr| ip == "93.184.216.34".parse::<IpAddr>().unwrap() || ip == "2606:2800:220:1::1".parse::<IpAddr>().unwrap(); // privacy-check: ok — address literal in an SSRF test/rule
    for host_addr in ["93.184.216.34", "2606:2800:220:1::1", "::ffff:93.184.216.34"] { // privacy-check: ok — address literal in an SSRF test/rule
        let mixed = [sock("8.8.8.8"), sock(host_addr)]; // privacy-check: ok — address literal in an SSRF test/rule
        assert_eq!(judge_resolved_with(&mixed, 0, FetchOrigin::Agent, own), Err("private-network".into()), "{host_addr}");
        assert_eq!(judge_resolved_with(&mixed, 2, FetchOrigin::Agent, own), Err("redirect-to-private-network".into()), "{host_addr}");
        assert_eq!(judge_resolved_with(&mixed, 0, FetchOrigin::Document, own), Err("private-network".into()), "{host_addr}");
        assert_eq!(judge_resolved_with(&mixed, 0, FetchOrigin::User, own), Ok(()), "{host_addr}: hop 0 of a typed URL");
        assert!(judge_resolved_with(&mixed, 1, FetchOrigin::User, own).is_err(), "{host_addr}: a redirect is not typed");
    }
    assert_eq!(judge_resolved_with(&[sock("8.8.8.8")], 0, FetchOrigin::Agent, own), Ok(())); // privacy-check: ok — address literal in an SSRF test/rule
}

/// The real probe: an address the kernel lets a socket bind is ours.
/// Loopback always is; a documentation address never is. An IP-literal hop
/// is judged by it too (no pin to check, so `resolve_hop` must).
#[tokio::test]
async fn the_own_address_probe_asks_the_kernel_and_judges_ip_literals() {
    assert!(is_own_address("127.0.0.1".parse().unwrap())); // privacy-check: ok — address literal in an SSRF test/rule
    assert!(is_own_address("::ffff:127.0.0.1".parse().unwrap()), "mapped forms are judged as v4"); // privacy-check: ok — address literal in an SSRF test/rule
    assert!(!is_own_address(IpAddr::V4(std::net::Ipv4Addr::new(192, 0, 2, 77))));
    assert!(!is_own_address(IpAddr::V6(std::net::Ipv6Addr::new(0x2001, 0xdb8, 1, 2, 3, 4, 5, 6))));
    // A global address of this host, when it has one the OS reports (a
    // connected UDP socket picks the source address a route would use).
    if let Ok(probe) = std::net::UdpSocket::bind("0.0.0.0:0").and_then(|s| s.connect("8.8.8.8:53").map(|()| s)) { // privacy-check: ok — address literal in an SSRF test/rule
        if let Ok(local) = probe.local_addr() {
            assert!(is_own_address(local.ip()), "{local}");
        }
    }
    for literal in ["http://127.0.0.1:9/", "http://[::1]:9/"] {
        let url = u(literal);
        if literal.contains("::1") && std::net::UdpSocket::bind("[::1]:0").is_err() {
            continue; // no IPv6 loopback on this host
        }
        assert_eq!(resolve_hop(&url, 0, FetchOrigin::Agent).await, Err("private-network".into()), "{literal}");
        assert_eq!(resolve_hop(&url, 1, FetchOrigin::Document).await, Err("redirect-to-private-network".into()), "{literal}");
        assert_eq!(resolve_hop(&url, 0, FetchOrigin::User).await, Ok(None), "{literal}: a typed URL");
    }
    assert_eq!(resolve_hop(&u("http://192.0.2.77:9/"), 0, FetchOrigin::Agent).await, Ok(None));
}

/// End to end against a real loopback socket: an agent fetch of it is
/// refused before any connection (the listener never accepts), and a
/// redirect from a reachable first hop to a private address is refused at
/// the hop, not followed.
#[tokio::test]
async fn an_agent_fetch_never_connects_to_loopback_and_a_redirect_into_it_is_refused() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let seen = hits.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else { return };
            seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let mut buf = [0u8; 1024];
            let _ = socket.read(&mut buf).await;
            let reply = format!("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{port}/next\r\nContent-Length: 0\r\n\r\n");
            let _ = socket.write_all(reply.as_bytes()).await;
        }
    });
    let url = format!("http://127.0.0.1:{port}/");
    assert_eq!(fetch_for_agent(&url).await.unwrap_err(), "loopback");
    assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 0, "no connection was made");
    // A typed URL may start on loopback; the redirect back into it is a
    // server-chosen hop and stops there.
    assert_eq!(fetch_reader(&url).await.unwrap_err(), "redirect-to-loopback");
    assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 1, "only the first hop was fetched");
    assert_eq!(fetch_for_agent("file:///etc/passwd").await.unwrap_err(), "scheme:file");
    assert_eq!(fetch_for_agent("ftp://example.com/x").await.unwrap_err(), "scheme:ftp");
    assert_eq!(fetch_for_agent("https://u:p@example.com/").await.unwrap_err(), AGENT_USERINFO);
}

// ── The security readout ────────────────────────────────────────────────

#[test]
fn the_security_readout_shows_both_host_forms_and_never_the_userinfo() {
    let s = security_for(&u("https://xn--80ak6aa92e.example/x"), TlsState::Secure);
    assert_eq!(
        s.punycode_warning.as_deref(),
        Some("xn--80ak6aa92e.example")
    );
    assert_eq!(s.scheme, "https");
    let s = security_for(&u("https://example.com@evil.example/"), TlsState::Secure);
    assert_eq!(s.host_display, "evil.example");
    assert_eq!(s.punycode_warning, None);
}
