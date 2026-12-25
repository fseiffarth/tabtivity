//! The in-app browser's engine-side work: reader-mode fetching, the live-page
//! window registry, and download quarantine.
//!
//! # The shape of this feature, and why it is this shape
//!
//! Planner C established that an in-pane embedded child webview is not
//! buildable on Linux: `tauri-runtime-wry` packs a child webview into the
//! window's `default_vbox()` (a `GtkBox`; since 2.13 the window's `gtk::Fixed`
//! when it has one, and ours have none), where wry sets `is_in_fixed_parent =
//! false` and `WebView::set_bounds` becomes a no-op. A GtkBox stacks its
//! children vertically and ignores x/y. So there are two surfaces and neither
//! is an embedded pane:
//!
//! 1. **Reader mode** — this module fetches the page in the *backend*, over
//!    rustls, and runs it through the mail client's `ammonia` pipeline before a
//!    single attacker byte reaches a webview. The frontend renders the result in
//!    an `<iframe sandbox="" srcdoc>`. **No JavaScript ever runs.** Every
//!    property the mail client proved applies unchanged, because it is literally
//!    the same sanitizer.
//! 2. **A live-page window** — a separate hardened `WebviewWindow`, ephemeral
//!    profile, deny-by-default permissions, its own `browser-*` label that no
//!    capability grants anything to. Spawned only by an explicit user action.
//!
//! # Two gaps this design cannot close, disclosed rather than glossed
//!
//! **(a) There is no sub-resource request filter, on any platform.** Tauri's
//! `on_navigation` is wired to WebKitGTK's `decide-policy` for
//! `PolicyDecisionType::NavigationAction` only, which covers top-level *and*
//! iframe navigations but **not** `fetch`/`XHR`/`<img>`/`<script>`.
//! `on_web_resource_request` sounds like the missing hook and is not — its only
//! call site in Tauri is the handler for Tauri's own `tauri://` protocol, and it
//! never fires for an `https://` request. Consequence, stated plainly: **a live
//! page loaded from a public origin can `fetch("http://127.0.0.1:11434/")` and
//! port-scan this machine**, and through an active VPN tunnel it can reach the
//! network that tunnel joined. Nothing here stops that. What bounds it: Tabtivity's
//! own IPC is not an HTTP listener, so a scanner finds no Tabtivity port; the
//! profile is ephemeral, so findings cannot be correlated across sessions; and
//! the *navigation* gate prevents the far worse case of the page **becoming** a
//! local origin — but only when the private address is spelled as a literal
//! (see (c)). Closing it needs an upstream wry/Tauri resource-request hook.
//! Reader mode does not have this gap at all — it has no renderer and no network
//! of its own.
//!
//! **(c) The gate judges a *name*, never the address it resolves to.**
//! [`web_safety::navigation_decision`] classifies `Host::Domain` syntactically:
//! `localhost`, `.local`/`.internal`/`.home.arpa`/`.lan`/`.intranet`, and
//! everything else is "globally routable". It performs no DNS resolution, so a
//! hostname whose A record points inside — a wildcard resolver such as
//! `127-0-0-1.<some-public-wildcard-dns>`, an attacker's own zone, or an
//! organisation's internal name published in public DNS — is judged **Allow**.
//! Two consequences, both real and neither closed here:
//!
//! **The reader half is closed** (`resolve_hop`, below): every hop is resolved
//! before it is connected to, a hop the server chose is refused unless *every*
//! address behind the name is globally routable, and the connection is pinned to
//! the addresses that were checked so DNS cannot answer differently the second
//! time. What remains of (c) is therefore the live window only:
//!
//! - a live page can navigate itself onto a loopback/private service **by name**
//!   and therefore *become* same-origin with it, which is exactly what (a)'s
//!   compensating control was supposed to prevent. It is not fixable from app
//!   code: `on_navigation` is a synchronous callback on the UI thread and WebKit
//!   resolves the name itself afterwards, so any check here is both blocking and
//!   racy. This is the reason the live window is behind its own default-off
//!   setting (`Settings::browser_live_pages`) rather than riding the same flag
//!   that enables the browser.
//!
//! **(d) `ws://` reaches loopback regardless of the scheme allowlist.** `ws`/`wss`
//! are in the hard-blocked list, which reads as protection and is not: wry wires
//! `on_navigation` to `PolicyDecisionType::NavigationAction` only, and
//! `new WebSocket(…)` is not a navigation. WebSocket has **no CORS** — it relies
//! entirely on the server checking `Origin`, which loopback development servers
//! routinely skip — so a live page can both read from and write to a Vite HMR
//! socket, a notebook kernel or a debug adapter. Materially worse than (a), same
//! non-fixability, and the second reason live pages are opt-in.
//!
//! **(b) Autoplay cannot be disabled.** `wry::WebViewAttributes::autoplay`
//! defaults to `true` and Tauri never sets it — the field does not appear in
//! `tauri-runtime` or `tauri-runtime-wry`, so there is no API to turn it off.
//! A live page can play audio and video the instant it loads. Not a
//! confidentiality problem; a startle-and-resources one. Reader mode has no
//! media elements at all (they are not in ammonia's tag allowlist). Fixing it
//! needs `WebviewBuilder::autoplay(bool)` upstream.
//!
//! # The one rule downloads obey
//!
//! **The page chooses the bytes. It never chooses the path.** Every download
//! lands in a quarantine directory Tabtivity picked, is inspected there
//! non-executable, and reaches the user's filesystem only through an OS-native
//! save dialog raised from Rust, one file at a time. Quarantine lives under
//! `<state_dir>/browser/quarantine/` — machine state, deliberately **outside
//! every project tree**, because a file routed into a project can be
//! `git add -A`'d and replicated to a remote host by byte-sync or lockstep.

use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use url::Url;

use crate::schema::browser::{SecurityState, TlsState};
use crate::services::mail_sanitize;
use crate::services::web_safety::{
    self, describe_url, navigation_decision, BlockReason, ConfirmReason, NavContext, NavDecision,
};
use crate::storage;

// ── Budgets ─────────────────────────────────────────────────────────────────

/// Largest page reader mode will decode. Matches the mail sanitizer's own cap,
/// deliberately: the same `ammonia` pipeline runs on the result, and its
/// element/nesting budgets are tuned for a body of about this size.
pub const MAX_READER_BYTES: usize = 5 * 1024 * 1024;

/// Wall clock for one reader fetch, connect through last byte.
pub const READER_TIMEOUT: Duration = Duration::from_secs(15);

/// Redirect budget for a reader fetch. Deliberately far below the browser's own
/// [`web_safety::MAX_REDIRECTS`]: a *backend* fetch following a long chain is a
/// server-side-request-forgery amplifier, and three hops covers every real
/// shortener and canonicalization.
pub const MAX_READER_REDIRECTS: usize = 3;

/// Largest single download accepted into quarantine.
pub const MAX_DOWNLOAD_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// How many leading bytes are sniffed for the content check.
pub const SNIFF_BYTES: usize = 8192;

/// Longest page title kept.
const MAX_TITLE_CHARS: usize = 200;

/// A fixed, generic user agent. Not the OS's, not a real browser's version
/// string, not anything that varies between users — a reader fetch should not
/// be a fingerprint, and pretending to be a specific Chrome build would be a
/// lie that breaks the day sites start branching on it.
const READER_USER_AGENT: &str = concat!("Mozilla/5.0 (compatible; ", crate::app_name!(), " Reader)");

// ── Where things live ───────────────────────────────────────────────────────

/// The one directory the browser subsystem may touch. Machine-level, beside the
/// mail store and the VPN configs — never inside a project, because a project
/// tree is a git working copy that other subsystems replicate.
pub fn browser_dir() -> PathBuf {
    storage::state_dir().join("browser")
}

pub fn quarantine_root() -> PathBuf {
    browser_dir().join("quarantine")
}

/// Create a directory `0700` on Unix. Quarantine holds bytes the user has not
/// consented to yet; group and other have no business reading them.
fn create_private_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Delete everything under a quarantine root and recreate it empty.
///
/// Called at startup, the same posture `services::sandbox::sweep_orphans` takes
/// with stale containers: anything left here from a previous run is by
/// definition abandoned — the user either saved it (in which case the saved copy
/// is elsewhere) or did not (in which case they declined it).
pub fn sweep_quarantine_at(root: &Path) -> std::io::Result<()> {
    if root.exists() {
        std::fs::remove_dir_all(root)?;
    }
    create_private_dir(root)
}

pub fn sweep_quarantine() {
    let _ = sweep_quarantine_at(&quarantine_root());
}

// ── Download naming and staging ─────────────────────────────────────────────

/// Derive a display/save name for a download from its URL.
///
/// The filename source is attacker-controlled: the URL path (and, where an
/// engine exposes it, `Content-Disposition`, which Tauri's `on_download` does
/// not). It goes through the **shared** `web_safety::sanitize_attachment_name`,
/// the same one the mail client's attachments use — one implementation, one test
/// table, one set of bugs.
///
/// One browser-specific rule on top: **if the result has no extension, do not
/// invent one.** An extensionless file is harmless; a guessed `.exe` is not.
pub fn download_name_for(url: &Url) -> String {
    let last = url
        .path_segments()
        .and_then(|mut s| s.next_back().map(str::to_string))
        .unwrap_or_default();
    // Percent-decoding happens *before* sanitizing, because `%2e%2e%2f` is the
    // classic order-of-operations bypass and the sanitizer expects a decoded
    // name.
    let decoded = percent_decode(&last);
    let candidate = if decoded.trim().is_empty() {
        "download".to_string()
    } else {
        decoded
    };
    let safe = web_safety::sanitize_attachment_name(&candidate);
    if safe.value.is_empty() {
        "download".to_string()
    } else {
        safe.value
    }
}

/// Minimal, total percent-decoding. Invalid escapes are left verbatim rather
/// than dropped — a name that decodes to something different from what a
/// stricter decoder saw is how two layers disagree.
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Where one download is staged. `token` is a freshly minted opaque id, so two
/// downloads with the same name never collide and no name can address another
/// download's directory.
///
/// The name has already been through [`download_name_for`], which strips every
/// path separator, so the join cannot escape — and the test below asserts that
/// over ten thousand hostile names rather than trusting the argument.
pub fn quarantine_dest(root: &Path, token: &str, name: &str) -> PathBuf {
    let safe_token: String = token
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    let safe_name = web_safety::sanitize_attachment_name(name).value;
    root.join(if safe_token.is_empty() {
        "download".to_string()
    } else {
        safe_token
    })
    .join(safe_name)
}

/// Take every execute bit off a staged file and make it owner-only.
///
/// After the move to the user's chosen path the mode is **not** re-applied — the
/// file inherits the user's umask like any other saved file. It just never
/// *gains* `+x` from us.
pub fn harden_staged_file(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

/// What the bytes turned out to be.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Classification {
    /// Nothing to say.
    Ok,
    /// The sniffed type disagrees with what the name claims.
    TypeMismatch,
    /// The bytes are an executable, whatever the name says. **Labelled, not
    /// refused** — people download installers, and a browser that cannot is
    /// broken. This is exactly where the browser is deliberately less strict
    /// than the mail client, which does refuse.
    IsAProgram,
}

/// Extensions that name a program on some platform. Same list the mail client
/// uses for its executable-attachment warning.
const EXECUTABLE_EXTENSIONS: &[&str] = &[
    "exe",
    "com",
    "scr",
    "pif",
    "bat",
    "cmd",
    "msi",
    "msp",
    "cpl",
    "hta",
    "js",
    "jse",
    "vbs",
    "vbe",
    "wsf",
    "wsh",
    "ps1",
    "psm1",
    "sh",
    "bash",
    "zsh",
    "jar",
    "apk",
    "app",
    "dmg",
    "pkg",
    "lnk",
    "url",
    "scf",
    "reg",
    "inf",
    "desktop",
    "appref-ms",
    "library-ms",
    "gadget",
    "chm",
    "msc",
    "ade",
    "adp",
    "mde",
    "mdb",
];

/// Does the head of the file look like a program, regardless of its name?
///
/// This is the check that catches `holiday-photos.zip` that is really a Mach-O,
/// and it is why the classification is not driven by the extension alone.
pub fn sniffs_as_executable(head: &[u8]) -> bool {
    const MACHO: &[&[u8]] = &[
        &[0xFE, 0xED, 0xFA, 0xCE],
        &[0xFE, 0xED, 0xFA, 0xCF],
        &[0xCE, 0xFA, 0xED, 0xFE],
        &[0xCF, 0xFA, 0xED, 0xFE],
        // Universal binary / Java class share `CAFEBABE`; both are executable
        // content, so the ambiguity does not change the answer.
        &[0xCA, 0xFE, 0xBA, 0xBE],
    ];
    head.starts_with(b"MZ")
        || head.starts_with(b"\x7fELF")
        || head.starts_with(b"#!")
        || MACHO.iter().any(|m| head.starts_with(m))
}

/// Three signals, exactly as the mail client does it: **sniffed** (`infer` over
/// the head), **implied** (`mime_guess` from the sanitized name), and the
/// name's own extension. Tauri's `on_download` does not surface the response's
/// `Content-Type`, so the *declared* signal is unavailable here — noted rather
/// than faked.
pub fn classify(head: &[u8], name: &str) -> Classification {
    if sniffs_as_executable(head) {
        return Classification::IsAProgram;
    }
    let lower = name.to_ascii_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or_default();
    let has_ext = lower.contains('.');
    if has_ext && EXECUTABLE_EXTENSIONS.contains(&ext) {
        return Classification::IsAProgram;
    }
    // A zip carrying a JVM manifest is a runnable jar wearing a `.zip`.
    if head.starts_with(b"PK\x03\x04")
        && head
            .windows(b"META-INF/MANIFEST.MF".len())
            .any(|w| w == b"META-INF/MANIFEST.MF")
    {
        return Classification::IsAProgram;
    }

    let sniffed = infer::get(head).map(|t| t.mime_type().to_string());
    let implied = mime_guess::from_path(name).first().map(|m| m.to_string());
    match (sniffed, implied) {
        (Some(s), Some(i)) if s != i && !zip_container_alias(&s, &i) => {
            Classification::TypeMismatch
        }
        // `infer` recognizes no text formats, so a `.txt` or `.html` with no
        // magic is the normal case and must not read as a mismatch.
        _ => Classification::Ok,
    }
}

/// A great many formats *are* zip files — `.docx`, `.xlsx`, `.odt`, `.epub`,
/// `.apk`. When `infer` only gets as far as "this is a zip" and the name claims
/// one of them, that agreement is real, not a mismatch. The reverse (a name
/// claiming `.zip` over bytes that sniff as something else) is still reported.
fn zip_container_alias(sniffed: &str, implied: &str) -> bool {
    if sniffed != "application/zip" {
        return false;
    }
    const ZIP_BASED: &[&str] = &[
        "openxmlformats",
        "oasis.opendocument",
        "epub+zip",
        "java-archive",
        "vnd.android.package-archive",
        "vnd.ms-",
    ];
    ZIP_BASED.iter().any(|m| implied.contains(m))
}

/// The MIME the UI shows, preferring what the bytes actually are.
pub fn best_mime(head: &[u8], name: &str) -> Option<String> {
    infer::get(head)
        .map(|t| t.mime_type().to_string())
        .or_else(|| mime_guess::from_path(name).first().map(|m| m.to_string()))
}

// ── Live-window registry ────────────────────────────────────────────────────

/// What the backend knows about one live-page window.
#[derive(Debug, Clone)]
pub struct LiveRecord {
    pub label: String,
    pub url: Url,
    pub title: String,
    /// Non-globally-routable hosts the user has already accepted for **this**
    /// window. Seeded with the host it was opened on, because opening it *was*
    /// the confirmation. A navigation to a private address that is not in here
    /// is refused and reported as `browser:blocked`, so the "Open anyway, once"
    /// decision always goes back through a user action rather than being
    /// something a page can take on its own.
    pub approved_hosts: HashSet<String>,
}

fn live_registry() -> &'static Mutex<HashMap<String, LiveRecord>> {
    static LIVE: OnceLock<Mutex<HashMap<String, LiveRecord>>> = OnceLock::new();
    LIVE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Mint the next live-window label.
///
/// The `browser-` prefix is the whole of BC-3: `capabilities/browser.json`
/// matches it and grants nothing, and `capabilities/default.json` matches
/// `main`/`detached-*`/`present-*` and therefore never matches this. A label
/// outside this shape would silently land in nobody's capability, which is safe
/// but confusing, so the shape is also validated on the way in.
pub fn next_live_label() -> String {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("browser-{n}")
}

/// Whether a label is one the browser commands may act on. Mirrors
/// `presenter::valid_presenter_label`: without it, `browser_close_live` would
/// take a label from the frontend and destroy any window in the app, `main`
/// included.
pub fn valid_live_label(label: &str) -> bool {
    label.len() <= 64
        && label.len() > "browser-".len()
        && label.starts_with("browser-")
        && label
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn live_register(label: &str, url: &Url) {
    let mut approved = HashSet::new();
    if let Some(h) = url.host_str() {
        approved.insert(h.to_ascii_lowercase());
    }
    if let Ok(mut map) = live_registry().lock() {
        map.insert(
            label.to_string(),
            LiveRecord {
                label: label.to_string(),
                url: url.clone(),
                title: String::new(),
                approved_hosts: approved,
            },
        );
    }
}

pub fn live_get(label: &str) -> Option<LiveRecord> {
    live_registry().lock().ok()?.get(label).cloned()
}

pub fn live_set_url(label: &str, url: &Url) {
    if let Ok(mut map) = live_registry().lock() {
        if let Some(rec) = map.get_mut(label) {
            rec.url = url.clone();
        }
    }
}

pub fn live_set_title(label: &str, title: &str) {
    if let Ok(mut map) = live_registry().lock() {
        if let Some(rec) = map.get_mut(label) {
            rec.title = web_safety::strip_format_controls(title);
        }
    }
}

pub fn live_forget(label: &str) {
    if let Ok(mut map) = live_registry().lock() {
        map.remove(label);
    }
}

pub fn live_list() -> Vec<LiveRecord> {
    let Ok(map) = live_registry().lock() else {
        return Vec::new();
    };
    let mut out: Vec<LiveRecord> = map.values().cloned().collect();
    out.sort_by(|a, b| a.label.cmp(&b.label));
    out
}

/// The decision a live window's `on_navigation` handler makes.
///
/// Split out as a pure function taking the record, so the whole policy is
/// testable without a webview: the handler itself is three lines of glue around
/// this.
pub fn live_navigation_allowed(rec: &LiveRecord, target: &Url) -> Result<(), String> {
    let ctx = NavContext {
        current: Some(rec.url.clone()),
        redirects: 0,
    };
    match navigation_decision(target, &ctx) {
        NavDecision::Allow => Ok(()),
        NavDecision::Block(r) => Err(r.token()),
        NavDecision::Confirm(r) => {
            let host = target.host_str().unwrap_or_default().to_ascii_lowercase();
            if rec.approved_hosts.contains(&host) {
                Ok(())
            } else {
                Err(r.token().to_string())
            }
        }
    }
}

// ── Pending downloads ───────────────────────────────────────────────────────

/// A download staged in quarantine, waiting for the user's decision.
#[derive(Debug, Clone)]
pub struct PendingDownload {
    pub id: String,
    /// The per-download directory. Deleted whole on either decision, so a
    /// declined download leaves nothing at all.
    pub dir: PathBuf,
    pub file: PathBuf,
    pub name: String,
    pub mime: Option<String>,
    pub size: Option<u64>,
    pub classification: Classification,
}

fn downloads() -> &'static Mutex<HashMap<String, PendingDownload>> {
    static D: OnceLock<Mutex<HashMap<String, PendingDownload>>> = OnceLock::new();
    D.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Where a download was staged, keyed by the URL it was requested for.
///
/// Required, not an optimization: on macOS `DownloadEvent::Finished` reports
/// `path: None` unconditionally (a documented API limitation), so the
/// destination has to be remembered from `Requested` rather than read back from
/// the event.
fn staging() -> &'static Mutex<HashMap<String, (String, PathBuf)>> {
    static S: OnceLock<Mutex<HashMap<String, (String, PathBuf)>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn stage_remember(url: &str, token: &str, dest: &Path) {
    if let Ok(mut m) = staging().lock() {
        m.insert(url.to_string(), (token.to_string(), dest.to_path_buf()));
    }
}

pub fn stage_take(url: &str) -> Option<(String, PathBuf)> {
    staging().lock().ok()?.remove(url)
}

pub fn download_remember(pending: PendingDownload) {
    if let Ok(mut m) = downloads().lock() {
        m.insert(pending.id.clone(), pending);
    }
}

pub fn download_take(id: &str) -> Option<PendingDownload> {
    downloads().lock().ok()?.remove(id)
}

/// Forget and delete every pending download. Used by `browser_clear_data` and
/// at teardown.
pub fn downloads_clear() {
    if let Ok(mut m) = downloads().lock() {
        for (_, p) in m.drain() {
            let _ = std::fs::remove_dir_all(&p.dir);
        }
    }
    if let Ok(mut m) = staging().lock() {
        m.clear();
    }
}

// ── Reader mode ─────────────────────────────────────────────────────────────

/// The result of a reader fetch, before it is shaped into the IPC type.
#[derive(Debug, Clone)]
pub struct FetchedPage {
    pub final_url: Url,
    pub title: String,
    pub html: String,
    pub truncated: bool,
    pub blocked_remote: u32,
    pub tls: TlsState,
}

/// Content types reader mode knows how to render. Anything else is refused with
/// a typed error naming the type, so the frontend can offer *Open live page*
/// rather than showing a blank pane.
fn readable_content_type(ct: &str) -> Option<bool> {
    let base = ct
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match base.as_str() {
        "" | "text/html" | "application/xhtml+xml" | "application/xml" | "text/xml" => Some(true),
        "text/plain" | "text/markdown" => Some(false),
        _ => None,
    }
}

/// Charset label from a `Content-Type`, then from an early `<meta charset>`,
/// then UTF-8. **Never** the renderer's own sniffing — that is the layer whose
/// disagreement with ours would be the bug.
fn decode_body(bytes: &[u8], content_type: &str) -> String {
    let label = content_type
        .split(';')
        .skip(1)
        .filter_map(|p| {
            let p = p.trim();
            p.strip_prefix("charset=")
                .or_else(|| p.strip_prefix("charset ="))
        })
        .map(|v| v.trim_matches('"').trim().to_string())
        .next()
        .or_else(|| meta_charset(&bytes[..bytes.len().min(2048)]));

    let encoding = label
        .as_deref()
        .and_then(|l| encoding_rs::Encoding::for_label(l.as_bytes()))
        .unwrap_or(encoding_rs::UTF_8);
    let (text, _, _) = encoding.decode(bytes);
    text.into_owned()
}

fn meta_charset(head: &[u8]) -> Option<String> {
    let s = String::from_utf8_lossy(head).to_ascii_lowercase();
    let idx = s.find("charset")?;
    let rest = &s[idx + "charset".len()..];
    let rest = rest.trim_start().strip_prefix('=')?.trim_start();
    // A quoted value terminates on its own quote; an unquoted one on the next
    // delimiter. Looking for `"` in both cases would find the OPENING quote and
    // yield an empty label — which reads as "no charset declared" and silently
    // decodes the page as UTF-8.
    let (rest, terminators): (&str, &[char]) = match rest.chars().next() {
        Some('"') => (&rest[1..], &['"']),
        Some('\'') => (&rest[1..], &['\'']),
        _ => (rest, &['>', ';', ' ', '\t', '\r', '\n', '/']),
    };
    let end = rest
        .find(|c: char| terminators.contains(&c))
        .unwrap_or(rest.len());
    let label = rest[..end].trim();
    if label.is_empty() {
        None
    } else {
        Some(label.to_string())
    }
}

/// Pull the `<title>` out of the RAW document, before sanitizing — ammonia
/// removes `<title>` **with its contents** (it is one of the elements the
/// renderer re-parses differently, i.e. a classic mXSS site), so after the
/// sanitizer there is nothing left to read.
pub fn extract_title(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    let Some(open) = lower.find("<title") else {
        return String::new();
    };
    let Some(gt) = lower[open..].find('>') else {
        return String::new();
    };
    let start = open + gt + 1;
    let end = lower[start..]
        .find("</title")
        .map(|i| start + i)
        .unwrap_or(raw.len());
    let text = &raw[start..end.min(raw.len())];
    let text = text
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ");
    // A title is a label rendered in Tabtivity's own chrome, so bidi and format
    // controls come out: `example.com — Secure  \u{2069}` is a real technique.
    let text = web_safety::strip_format_controls(&text);
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    text.chars().take(MAX_TITLE_CHARS).collect()
}

/// Decide whether one reader hop may proceed.
///
/// Hop 0 is the URL the **user** asked for, so a loopback or private address is
/// allowed — a developer reading their own dev server's docs is a real thing,
/// and it is a user action, not a page's.
///
/// Every later hop is chosen by the **server**, so a private address there is a
/// redirect into the machine's own network from a public page: the classic
/// server-side-request-forgery step, and the reason `169.254.169.254` is on
/// every SSRF cheat sheet. Those are refused outright.
///
/// **Scope:** this function judges the address *literal* only — it is pure, and
/// a pure function cannot resolve. A later hop to a **hostname** that resolves
/// inside (`169.254.169.254` by way of a wildcard resolver, say) passes here and
/// is caught by [`resolve_hop`], which runs on every hop of a reader fetch and
/// pins the connection to the addresses it checked. Neither is sufficient alone:
/// this one bounds the spelling, that one bounds the resolution.
pub fn reader_hop_allowed(url: &Url, previous: Option<&Url>, hop: usize) -> Result<(), String> {
    hop_allowed(url, previous, hop, user_origin())
}

/// The origin of a reader or ICS fetch the user asked for. On a desktop that
/// is [`FetchOrigin::User`]. On a server the *client* asked, from another
/// machine, and the server's own network is not the client's to aim at, so
/// hop 0 is judged like a document's ([`FetchOrigin::Client`]).
fn user_origin() -> FetchOrigin {
    if crate::services::server::is_server() {
        FetchOrigin::Client
    } else {
        FetchOrigin::User
    }
}

/// Who chose the first URL of a backend fetch, which decides how far into the
/// machine's own network that first hop may reach.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FetchOrigin {
    /// Typed or clicked by the user (a reader tab, a calendar feed): hop 0 may
    /// be a loopback or private address, as [`reader_hop_allowed`] explains.
    User,
    /// Named by a document's *contents* (an image in a markdown preview). The
    /// user agreed to fetch the document's images, not to aim a request at a
    /// particular address, so hop 0 is judged as though a server had chosen it —
    /// no loopback, no private network — and every hop must be `https`.
    Document,
    /// Chosen by a *model* reading untrusted pages (the assistant's web lane,
    /// [`fetch_for_agent`]): judged like [`FetchOrigin::Document`] on hop 0 —
    /// no loopback, no private network, every address a name resolves to must
    /// be globally routable — but `http` is allowed as well as `https`, and a
    /// URL carrying userinfo is refused on every hop.
    Agent,
    /// A reader or ICS URL a client typed, fetched by a server
    /// ([`user_origin`]): the address rule of [`FetchOrigin::Document`] on hop
    /// 0 and no proxy, but `http` is allowed, as for [`FetchOrigin::User`].
    Client,
}

fn hop_allowed(url: &Url, previous: Option<&Url>, hop: usize, origin: FetchOrigin) -> Result<(), String> {
    if hop > MAX_READER_REDIRECTS {
        return Err(BlockReason::RedirectLoop.token());
    }
    let https_only = origin == FetchOrigin::Document;
    if url.scheme() != "https" && (https_only || url.scheme() != "http") {
        return Err(BlockReason::Scheme(url.scheme().to_ascii_lowercase()).token());
    }
    // Credentials in a URL would be sent as Basic auth to whatever host the
    // page (or a redirect) names; a model has no business holding any.
    if origin == FetchOrigin::Agent && (!url.username().is_empty() || url.password().is_some()) {
        return Err(AGENT_USERINFO.to_string());
    }
    let ctx = NavContext {
        current: previous.cloned(),
        redirects: hop,
    };
    match navigation_decision(url, &ctx) {
        NavDecision::Allow => Ok(()),
        NavDecision::Block(r) => Err(r.token()),
        NavDecision::Confirm(r) => match (origin, hop) {
            (FetchOrigin::User, 0) => Ok(()),
            (FetchOrigin::Document | FetchOrigin::Agent | FetchOrigin::Client, 0) => Err(r.token().to_string()),
            _ => Err(format!("redirect-to-{}", r.token())),
        },
    }
}

/// Fetch raw bytes with the reader's whole network discipline — hop 0 vs.
/// later-hop SSRF judging, DNS-pinned redirect following, the size cap — but
/// none of the HTML-specific decisions (content-type gate, sanitize). Shared
/// by [`fetch_reader`] and `commands::calendar`'s ICS-subscription fetch,
/// which both need the same "may this backend touch this URL" answer and would
/// otherwise carry two copies of the SSRF defence to keep in sync.
async fn fetch_raw(raw: &str) -> Result<(Vec<u8>, String, Url, bool), String> {
    fetch_raw_from(raw, user_origin()).await
}

async fn fetch_raw_from(raw: &str, origin: FetchOrigin) -> Result<(Vec<u8>, String, Url, bool), String> {
    let mut url = Url::parse(raw).map_err(|_| BlockReason::Unparsable.token())?;
    hop_allowed(&url, None, 0, origin)?;

    let mut hop = 0usize;
    let response = loop {
        // Resolve BEFORE connecting, judge the addresses, then pin them — see
        // `resolve_hop`. The client is rebuilt per hop because the pin is a
        // builder-level setting; three hops of client construction is nothing
        // against one network round trip, and sharing a client across hops would
        // mean the pin for hop 1 still applied at hop 2.
        let pin = resolve_hop(&url, hop, origin).await?;
        let client = reader_client(pin.as_ref(), origin)?;
        let resp = client
            .get(url.clone())
            .send()
            .await
            .map_err(|e| format!("fetch-failed: {}", tidy_transport_error(&e.to_string())))?;
        let status = resp.status();
        if status.is_redirection() {
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "redirect-without-location".to_string())?;
            let next = url
                .join(location)
                .map_err(|_| BlockReason::Unparsable.token())?;
            hop += 1;
            hop_allowed(&next, Some(&url), hop, origin)?;
            url = next;
            continue;
        }
        if !status.is_success() {
            return Err(format!("http-status:{}", status.as_u16()));
        }
        break resp;
    };

    let final_url = response.url().clone();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    // Read with a hard cap rather than `bytes()`: a hostile (or merely huge)
    // response must not be able to decide how much memory this process uses.
    let mut body: Vec<u8> = Vec::new();
    let mut response = response;
    let mut over_cap = false;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("fetch-failed: {}", tidy_transport_error(&e.to_string())))?
    {
        if body.len() + chunk.len() > MAX_READER_BYTES {
            let room = MAX_READER_BYTES.saturating_sub(body.len());
            body.extend_from_slice(&chunk[..room]);
            over_cap = true;
            break;
        }
        body.extend_from_slice(&chunk);
    }

    Ok((body, content_type, final_url, over_cap))
}

/// Fetch a page and sanitize it. **The whole point is where this runs**: in the
/// backend, so the unsanitized bytes never exist inside a webview process at
/// all. A frontend sanitizer would mean the raw attacker HTML is already a JS
/// string in the app origin when sanitization runs, and any bug in the
/// surrounding code — a stray log, a devtools hook, a refactor that renders
/// before it sanitizes — is app-origin XSS with a live IPC bridge.
pub async fn fetch_reader(raw: &str) -> Result<FetchedPage, String> {
    fetch_page(raw, user_origin()).await
}

/// The reason token for a URL with a user name or password, on any hop of an
/// agent fetch. Not shown to a user, so it is not in `REASON_TOKENS`.
pub const AGENT_USERINFO: &str = "userinfo";

/// The assistant web lane's page fetch (`services::web_lane`). The URL is a
/// *model's* choice, made after reading untrusted pages, so it gets the
/// strictest address rule this module has: [`FetchOrigin::Agent`] judges hop 0
/// like any later hop (a literal or resolved loopback, private, link-local,
/// CGNAT or ULA address is refused, a name with one non-public answer too),
/// follows at most [`MAX_READER_REDIRECTS`] redirects, each re-judged and
/// DNS-pinned, and caps the body at [`MAX_READER_BYTES`] and the time at
/// [`READER_TIMEOUT`] per request. `http` is allowed; userinfo is not. The
/// result is the reader's sanitised HTML, which the lane turns to plain text.
pub async fn fetch_for_agent(raw: &str) -> Result<FetchedPage, String> {
    fetch_page(raw.trim(), FetchOrigin::Agent).await
}

async fn fetch_page(raw: &str, origin: FetchOrigin) -> Result<FetchedPage, String> {
    let (body, content_type, final_url, over_cap) = fetch_raw_from(raw, origin).await?;
    let is_html = readable_content_type(&content_type)
        .ok_or_else(|| format!("unsupported-content-type:{content_type}"))?;

    // Decoding, title extraction and sanitising run over up to 5 MB of a
    // stranger's bytes (a hostile page can make that slow): off the async
    // workers, which the lane's call deadline cannot preempt.
    let (title, html, truncated, blocked_remote) = tokio::task::spawn_blocking(move || {
        let text = decode_body(&body, &content_type);
        let title = if is_html {
            extract_title(&text)
        } else {
            String::new()
        };

        // THE sanitizer — the mail client's, unchanged. No `href` survives, no
        // attribute can load anything remote, and `script`/`style`/`noscript` are
        // removed with their contents.
        let source = if is_html {
            text
        } else {
            mail_sanitize::plain_text_to_html(&text)
        };
        let clean = mail_sanitize::sanitize_message_html(&source).map_err(|e| e.to_string())?;
        Ok::<_, String>((title, clean.html, clean.truncated || over_cap, clean.remote_refs))
    })
    .await
    .map_err(|e| format!("fetch-failed: sanitiser stopped: {e}"))??;

    Ok(FetchedPage {
        tls: if final_url.scheme() == "https" {
            TlsState::Secure
        } else {
            TlsState::Insecure
        },
        title,
        html,
        truncated,
        blocked_remote,
        final_url,
    })
}

/// Fetch an `.ics` subscription feed (the calendar's "Refresh from URL",
/// `commands::calendar::calendar_fetch_ics`) and decode it to text.
///
/// Deliberately **not** `fetch_reader`: an ICS body is handed to
/// `src/lib/calendar/ics.ts`'s parser, never rendered as markup, so there is nothing
/// here for the mail sanitizer to do — it would only risk mangling a `\n`
/// inside a folded content line. The SSRF defence (hop judging, DNS pinning,
/// the size cap) is `fetch_raw`'s and is identical to the reader's.
///
/// The one content check that *is* worth making: a feed URL is something the
/// user pasted once and this runs on every click of "Refresh", so a redirect
/// to a login page or an expired link should fail loudly rather than hand the
/// frontend parser an HTML document it will silently import zero events from.
pub async fn fetch_ics(raw: &str) -> Result<String, String> {
    let (body, content_type, _final_url, _over_cap) = fetch_raw(raw).await?;
    let text = decode_body(&body, &content_type);
    if !text
        .trim_start_matches('\u{feff}')
        .trim_start()
        .starts_with("BEGIN:VCALENDAR")
    {
        return Err("not-icalendar".to_string());
    }
    Ok(text)
}

/// Cap on one image a document names. A README badge is a few kilobytes; the
/// bytes cross the IPC boundary as base64, so the reader's 5 MB page cap would
/// be far more than a preview image has any business costing.
pub const MAX_DOCUMENT_IMAGE_BYTES: usize = 2 * 1024 * 1024;

/// The raster and vector formats an `<img>` can show. Anything else a server
/// answers with — an HTML login page, a JSON error — is refused rather than
/// handed to the webview as a blob of unknown type.
const DOCUMENT_IMAGE_TYPES: &[&str] = &[
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/avif",
    "image/bmp",
    "image/svg+xml",
    "image/x-icon",
    "image/vnd.microsoft.icon",
];

pub struct DocumentImage {
    pub mime: String,
    pub bytes: Vec<u8>,
}

/// The accepted image type for a `Content-Type` header, or `None`.
pub fn document_image_mime(content_type: &str) -> Option<&'static str> {
    let essence = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    DOCUMENT_IMAGE_TYPES.iter().copied().find(|t| *t == essence)
}

/// Fetch one remote image a markdown document names — only ever after the user
/// clicked "Load" on that document (`commands::markdown`).
///
/// The page's CSP stays `img-src 'self' data: blob:`, so a document can never
/// make the webview reach the network by itself; this is the one door, and it is
/// narrower than the reader's. The URL is the *document's* choice, so
/// [`FetchOrigin::Document`] applies to every hop: `https` only, and no address
/// on this machine or its local network (which is also what stops a planted
/// file from turning a preview into requests against a LAN device). No cookies,
/// no `Referer` — `reader_client`'s properties, unchanged. An SVG is safe to
/// return: the frontend shows it through `<img>`, where it runs no script and
/// loads nothing.
pub async fn fetch_document_image(raw: &str) -> Result<DocumentImage, String> {
    let (body, content_type, _final_url, over_cap) =
        fetch_raw_from(raw.trim(), FetchOrigin::Document).await?;
    if over_cap || body.len() > MAX_DOCUMENT_IMAGE_BYTES {
        return Err("image-too-large".to_string());
    }
    let mime = document_image_mime(&content_type)
        .ok_or_else(|| format!("unsupported-content-type:{content_type}"))?;
    Ok(DocumentImage {
        mime: mime.to_string(),
        bytes: body,
    })
}

/// Whether a fetch of this origin goes through the environment's proxy
/// (`HTTP(S)_PROXY`). Only a URL the user typed on this machine does. A
/// proxy resolves the name itself, past the address check and the pin of
/// [`resolve_hop`], so an address a model, a document (a markdown image) or a
/// remote client chose never uses one (`docs/done/assistant_plan.md`, decision 15;
/// threat-model gap 63). A machine that reaches the internet only through a
/// proxy therefore loads no remote markdown images.
fn honours_proxy_env(origin: FetchOrigin) -> bool {
    origin == FetchOrigin::User
}

/// Build the reader's HTTP client.
///
/// Split out so it can be constructed in a unit test: `reqwest` is compiled
/// with `rustls-no-provider`, i.e. it takes the process-default
/// `CryptoProvider`, and rustls 0.23 **panics** rather than erroring when none
/// is installed. That panic would happen on a user's machine, inside a
/// command, the first time they opened a reader tab — so the install is done
/// here (idempotent, and independent of whether the mail client was ever
/// touched) and a test builds the client to prove it.
///
/// The client itself has **no cookie store** (the `cookies` feature is off),
/// sends no `Referer`, follows no redirect of its own, and validates against
/// the OS trust store via `rustls-native-certs`. There is no knob anywhere on
/// it for ignoring a certificate error.
///
/// `origin` decides the one thing that differs between callers: whether the
/// `HTTP(S)_PROXY` environment applies ([`honours_proxy_env`]).
///
/// `pin` is the `(hostname, addresses)` pair [`resolve_hop`] already checked. It
/// is what makes that check mean anything: without it the resolver is consulted
/// a second time when the connection is made, and a hostile authoritative server
/// answering with a public address for the check and a private one for the
/// connect walks straight through. This is the DNS-rebinding shape, and a
/// check-then-connect gate that does not pin is decoration.
fn reader_client(pin: Option<&(String, Vec<SocketAddr>)>, origin: FetchOrigin) -> Result<reqwest::Client, String> {
    crate::services::crypto_provider::install_crypto_provider();
    let mut builder = reqwest::Client::builder()
        .user_agent(READER_USER_AGENT)
        // Every hop is re-checked by us, so the client must not follow any on
        // its own — an automatic redirect is a hop the gate never sees.
        .redirect(reqwest::redirect::Policy::none())
        .timeout(READER_TIMEOUT)
        // No `Referer`: a reader fetch must not tell the destination which page
        // the URL came from.
        .referer(false);
    if !honours_proxy_env(origin) {
        builder = builder.no_proxy();
    }
    if let Some((host, addrs)) = pin {
        builder = builder.resolve_to_addrs(host, addrs);
    }
    builder.build().map_err(|e| format!("reader-client: {e}"))
}

/// Resolve one reader hop's hostname and judge the **addresses** behind it.
///
/// This is the other half of [`reader_hop_allowed`], and the half that closes
/// disclosed gap (c) for reader mode. `reader_hop_allowed` judges the *name*
/// syntactically, which is all a pure function can do; a name like
/// `127-0-0-1.<a public wildcard resolver>` is a perfectly ordinary domain by
/// that measure and resolves to loopback. So each hop is resolved here, and a
/// hop the **server** chose (`hop > 0`) is refused unless *every* address behind
/// it is globally routable — every, not any, because a name with one public and
/// one private answer is a rebinding primitive, not a compromise.
///
/// Hop 0 keeps the same allowance the syntactic gate gives it: the user asked
/// for it, and reading your own dev server is the point. Its addresses are still
/// returned, because pinning hop 0 costs nothing and keeps one code path.
///
/// Returns `None` when the URL's host is already an IP literal — there is no
/// name for DNS to change its mind about, and `reader_hop_allowed` has judged it.
///
/// A [`FetchOrigin::Document`] or [`FetchOrigin::Agent`] fetch gets the
/// later-hop rule on hop 0 as well: the address came out of a file or a
/// model, not from the user.
async fn resolve_hop(
    url: &Url,
    hop: usize,
    origin: FetchOrigin,
) -> Result<Option<(String, Vec<SocketAddr>)>, String> {
    let name = match url.host() {
        Some(url::Host::Domain(name)) => name.to_string(),
        // A literal has no name to resolve and `hop_allowed` judged its range;
        // a model-chosen one must also not be one of this host's own addresses.
        Some(url::Host::Ipv4(ip)) => return reject_own_literal(IpAddr::V4(ip), hop, origin),
        Some(url::Host::Ipv6(ip)) => return reject_own_literal(IpAddr::V6(ip), hop, origin),
        None => return Ok(None),
    };
    let port = url
        .port_or_known_default()
        .ok_or_else(|| BlockReason::NoHost.token())?;
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), port))
        .await
        .map_err(|e| format!("fetch-failed: {}", tidy_transport_error(&e.to_string())))?
        .collect();
    if addrs.is_empty() {
        return Err("fetch-failed: name resolved to no address".to_string());
    }
    judge_resolved(&addrs, hop, origin)?;
    Ok(Some((name, addrs)))
}

/// An IP-literal hop: no pin, but a [`FetchOrigin::Document`] or
/// [`FetchOrigin::Agent`] one must not name an address of this machine.
fn reject_own_literal(ip: IpAddr, hop: usize, origin: FetchOrigin) -> Result<Option<(String, Vec<SocketAddr>)>, String> {
    judge_own(&[ip], hop, origin, is_own_address)?;
    Ok(None)
}

/// Whether `ip` is assigned to one of this machine's own interfaces.
///
/// A globally routable address can still be *this host*: the model learns its
/// own public IP from any "what is my IP" page, and a packet to it (or to its
/// global IPv6) is delivered locally, reaching every service bound to the
/// wildcard (a dev server, Ollama on `0.0.0.0`, a published Docker port). The
/// range checks in `web_safety` cannot see that, so ask the kernel: a UDP
/// socket can be bound only to an address the host owns (`EADDRNOTAVAIL`
/// otherwise, on Linux, macOS and Windows alike). Nothing is sent, and the
/// answer is live, so a changed address needs no cache invalidation.
///
/// Known limit: a host with only a private address behind a NAT router has
/// nothing local to match, so a hairpin through the router's public IPv4 is
/// not detected here (the router decides whether it loops back). Also, with
/// `net.ipv4.ip_nonlocal_bind=1` every address binds; that is detected once
/// ([`own_address_probe_is_trustworthy`]) and the check is then skipped rather
/// than refusing every public address.
fn is_own_address(ip: IpAddr) -> bool {
    let ip = unmap(ip);
    if !own_address_probe_is_trustworthy(ip.is_ipv6()) {
        return false;
    }
    probe_bind(ip)
}

fn probe_bind(ip: IpAddr) -> bool {
    std::net::UdpSocket::bind(SocketAddr::new(ip, 0)).is_ok()
}

/// A documentation address (never assigned) must NOT bind; if it does, the
/// kernel lets anything bind and a bind says nothing about ownership.
fn own_address_probe_is_trustworthy(v6: bool) -> bool {
    static V4: OnceLock<bool> = OnceLock::new();
    static V6: OnceLock<bool> = OnceLock::new();
    if v6 {
        *V6.get_or_init(|| !probe_bind(IpAddr::V6(std::net::Ipv6Addr::new(0x2001, 0x0db8, 0xffff, 0xffff, 0xffff, 0xffff, 0xffff, 0xfffe))))
    } else {
        *V4.get_or_init(|| !probe_bind(IpAddr::V4(std::net::Ipv4Addr::new(192, 0, 2, 254))))
    }
}

/// Refuse a model- or document-chosen address that is one of this machine's
/// own (`is_own` decides; injected so the verdict is testable without an
/// address the test host happens to have).
fn judge_own(addrs: &[IpAddr], hop: usize, origin: FetchOrigin, is_own: impl Fn(IpAddr) -> bool) -> Result<(), String> {
    // A typed URL's first hop is the user's own aim; every other hop is not.
    if hop == 0 && origin == FetchOrigin::User {
        return Ok(());
    }
    if addrs.iter().any(|ip| is_own(unmap(*ip))) {
        // The existing vocabulary, as for any other non-public address.
        let reason = ConfirmReason::PrivateNetwork.token();
        return Err(if hop > 0 { format!("redirect-to-{reason}") } else { reason.to_string() });
    }
    Ok(())
}

/// The address half of one hop's judgement: every address a name resolved to
/// must be globally routable — every, not any — once the hop is server- or
/// model-chosen. Split from [`resolve_hop`] so a mixed answer is testable
/// without a resolver.
fn judge_resolved(addrs: &[SocketAddr], hop: usize, origin: FetchOrigin) -> Result<(), String> {
    judge_resolved_with(addrs, hop, origin, is_own_address)
}

fn judge_resolved_with(addrs: &[SocketAddr], hop: usize, origin: FetchOrigin, is_own: impl Fn(IpAddr) -> bool) -> Result<(), String> {
    if hop > 0 || origin != FetchOrigin::User {
        for addr in addrs {
            if !address_is_global(addr.ip()) {
                // Reuses the existing `redirect-to-*` vocabulary rather than
                // minting a token for "resolved somewhere private": to the user
                // the two are the same event, and a new token would be a new
                // untranslated string. A document's own first hop was not a
                // redirect, so it carries the plain reach token instead.
                let reason = reach_reason(addr.ip()).token();
                return Err(if hop > 0 {
                    format!("redirect-to-{reason}")
                } else {
                    reason.to_string()
                });
            }
        }
    }
    let ips: Vec<IpAddr> = addrs.iter().map(SocketAddr::ip).collect();
    judge_own(&ips, hop, origin, is_own)
}

/// IPv4-mapped IPv6 (`::ffff:127.0.0.1`) is the same address as its IPv4 form
/// and must be judged as one — a resolver may hand back either.
fn unmap(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6
            .to_ipv4_mapped()
            .map(IpAddr::V4)
            .unwrap_or(IpAddr::V6(v6)),
        v4 => v4,
    }
}

/// Whether a *resolved* address is one a server-chosen hop may point at.
/// Delegates to the same `web_safety` classifier the syntactic gate uses, so the
/// two halves cannot disagree about what "private" means.
fn address_is_global(ip: IpAddr) -> bool {
    match unmap(ip) {
        IpAddr::V4(v4) => web_safety::is_globally_routable(&url::Host::<&str>::Ipv4(v4)),
        IpAddr::V6(v6) => web_safety::is_globally_routable(&url::Host::<&str>::Ipv6(v6)),
    }
}

/// Which flavour of "not the public internet" an address is, for the message.
fn reach_reason(ip: IpAddr) -> ConfirmReason {
    match unmap(ip) {
        IpAddr::V4(v4) if v4.is_loopback() => ConfirmReason::Loopback,
        IpAddr::V4(v4) if v4.is_link_local() => ConfirmReason::LinkLocal,
        IpAddr::V6(v6) if v6.is_loopback() => ConfirmReason::Loopback,
        // `fe80::/10`.
        IpAddr::V6(v6) if (v6.segments()[0] & 0xffc0) == 0xfe80 => ConfirmReason::LinkLocal,
        _ => ConfirmReason::PrivateNetwork,
    }
}

/// Transport errors quote the URL, which puts a user-supplied string into a
/// message the UI renders. Keep the reason, drop the echo.
fn tidy_transport_error(msg: &str) -> String {
    // A word "containing" a scheme, not one starting with it: the URL is
    // normally parenthesized (`for url (https://…):`), so a `starts_with`
    // filter would let the whole thing through.
    let cleaned: String = msg
        .split_whitespace()
        .filter(|w| !w.contains("://"))
        .collect::<Vec<_>>()
        .join(" ");
    web_safety::strip_format_controls(&cleaned)
        .chars()
        .take(200)
        .collect()
}

// ── Security readout ────────────────────────────────────────────────────────

/// Whether an OpenVPN tunnel Tabtivity started (or adopted) is up.
///
/// The browser makes **no** attempt to route around it. A per-webview proxy
/// that bypassed the tunnel would be a split tunnel Tabtivity invented, silently
/// contradicting what the user's `.ovpn` asked for and what the header's VPN
/// indicator says — a user who turned on a VPN to browse safely would be
/// browsing outside it *because of* a security feature. So this is reported,
/// never acted on.
pub fn vpn_active() -> bool {
    !crate::services::openvpn::active_configs().is_empty()
}

/// Build the chrome's security readout for a URL.
pub fn security_for(url: &Url, tls: TlsState) -> SecurityState {
    let d = describe_url(url);
    SecurityState {
        tls,
        scheme: url.scheme().to_string(),
        host_display: d.host,
        punycode_warning: d.punycode,
        vpn_active: vpn_active(),
    }
}

#[cfg(test)]
mod tests;
