//! Account usage without opening a tab: Claude print mode, Codex account RPC and
//! Antigravity's `agy usage --json`.
//!
//! `claude -p "/usage" --output-format json` prints what the `/usage` slash
//! command draws in-session — the 5-hour window, the weekly window, the
//! per-model weekly lines — into the JSON envelope's `result` field. The run is
//! client-side: it comes back reporting `num_turns: 0` and zero tokens, so
//! nothing here spends quota in order to ask how much quota is left. That is
//! what makes it safe to spawn because a phone asked, rather than only on a
//! schedule.
//!
//! Only recipes verified against an installed CLI are listed. An agent without
//! one is reported as *unsupported*, never guessed at — the same refusal
//! `WARMUPS` makes in `commands::agents`, and for the same reason: a wrong flag
//! either opens an interactive TUI on a null stdin that then sits there, or
//! runs nothing while the caller believes it ran.
//!
//! The panel's text is passed on as the CLI printed it (ANSI removed, bounded)
//! and parsed by the reader — `mobile-web/src/terminal/usageReport.ts` for the
//! phone. The format is an implementation detail of somebody else's CLI, so a
//! change to it must degrade to a readable block, not to an empty card.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// How long one usage run may take before it is killed. A print-mode `/usage`
/// answers in well under a second once the CLI is warm; the ceiling is here for
/// the cold start and for a CLI that stops on a first-run trust prompt, and it
/// sits below the bridge's own response deadline so the caller sees a stated
/// failure rather than a timed-out socket.
pub const USAGE_TIMEOUT: Duration = Duration::from_secs(15);

/// Longest panel text passed on. The real one is a few hundred bytes; the bound
/// exists so a CLI that decides to print its whole log cannot push a megabyte
/// through the bridge and onto a phone.
pub const MAX_USAGE_TEXT: usize = 8 * 1024;

/// How long a successful read is reused. Short enough that a reader watching a
/// window fill sees it move, long enough that reopening the sheet — or two
/// phones asking at once — does not spawn a CLI each time.
pub const CACHE_TTL: Duration = Duration::from_secs(60);

/// The shortest gap between two *forced* runs. A refresh means "ask the CLI
/// again", but a reader tapping it must not get one process per tap — a phone
/// on a flaky link retries, and the sheet's button is one thumb away from being
/// held down.
pub const REFRESH_FLOOR: Duration = Duration::from_secs(10);

/// Verified non-interactive usage entry points. Codex's app-server needs a
/// JSON-RPC handshake and `account/rateLimits/read`, never a model turn.
const RECIPES: &[(&str, &[&str])] = &[
    ("claude", &["-p", "/usage", "--output-format", "json"]),
    ("codex", &["app-server", "--listen", "stdio://"]),
    // 1.5.29 and later (`agent_versions::ANTIGRAVITY_USAGE_JSON_SINCE`): the
    // caller refuses it below that and when no login is stored. Quota
    // read-out only, never a conversation.
    ("antigravity", &["usage", "--json"]),
];

/// The one-shot usage argv for `agent_id`, or `None` when that CLI has no
/// readable usage panel.
pub fn usage_argv(agent_id: &str) -> Option<Vec<String>> {
    RECIPES
        .iter()
        .find(|(id, _)| *id == agent_id)
        .map(|(_, args)| args.iter().map(|s| (*s).to_string()).collect())
}

/// True when this agent has a usage recipe at all — what the caller reports as
/// `usage_supported`, so the reader is told "this CLI cannot say" instead of
/// being shown an empty panel.
pub fn is_supported(agent_id: &str) -> bool {
    RECIPES.iter().any(|(id, _)| *id == agent_id)
}

/// Drop the escape sequences a CLI writes even into a pipe. Print mode is
/// mostly plain, but `--output-format json` is not a promise about the text
/// *inside* the envelope, and one stray colour reset would reach the phone as
/// literal `[0m` in the middle of a percentage.
///
/// Deliberately a small recognizer, not a terminal emulator: CSI (`ESC [ … final`)
/// and the string-terminated families (OSC/DCS/APC/PM/SOS) are dropped whole,
/// any other `ESC x` loses both bytes, and everything else — including the box
/// drawing the panel is made of — is kept.
pub fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '\u{1b}' {
            if ch != '\r' {
                out.push(ch);
            }
            continue;
        }
        match chars.next() {
            // CSI: parameter and intermediate bytes, then one final byte.
            Some('[') => {
                for next in chars.by_ref() {
                    if ('\u{40}'..='\u{7e}').contains(&next) {
                        break;
                    }
                }
            }
            // OSC and friends run to BEL or to a string terminator (ESC \).
            Some(']' | 'P' | 'X' | '^' | '_') => {
                let mut escaped = false;
                for next in chars.by_ref() {
                    if next == '\u{7}' {
                        break;
                    }
                    if escaped {
                        if next == '\\' {
                            break;
                        }
                        escaped = false;
                    }
                    if next == '\u{1b}' {
                        escaped = true;
                    }
                }
            }
            // Any other two-byte escape: both bytes go.
            _ => {}
        }
    }
    out
}

/// Trim to `MAX_USAGE_TEXT`, on a character boundary, marking the cut so the
/// reader is never shown a silently truncated figure.
fn bounded(text: String) -> String {
    if text.len() <= MAX_USAGE_TEXT {
        return text;
    }
    let mut cut = MAX_USAGE_TEXT;
    while cut > 0 && !text.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}\n…", &text[..cut])
}

/// The panel text out of one finished run, or the reason there is none.
///
/// Claude's print mode wraps its answer in a JSON envelope whose `result` holds
/// the panel; an envelope flagged `is_error` carries the CLI's own complaint
/// there instead, and that complaint is the most useful thing to show. A
/// non-JSON stdout is passed through as-is, because a CLI that drops the
/// envelope has still printed something a reader can read.
pub fn report_text(stdout: &str, stderr: &str, code: Option<i32>) -> Result<String, String> {
    let envelope = serde_json::from_str::<serde_json::Value>(stdout.trim()).ok();
    let result = envelope
        .as_ref()
        .and_then(|value| value.get("result"))
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let failed = envelope
        .as_ref()
        .and_then(|value| value.get("is_error"))
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if let Some(text) = result {
        let text = bounded(strip_ansi(text).trim().to_string());
        return if failed { Err(text) } else { Ok(text) };
    }
    let plain = bounded(strip_ansi(stdout).trim().to_string());
    if !plain.is_empty() && code == Some(0) && envelope.is_none() {
        return Ok(plain);
    }
    let complaint = bounded(strip_ansi(stderr).trim().to_string());
    Err(if !complaint.is_empty() {
        complaint
    } else if !plain.is_empty() {
        plain
    } else {
        match code {
            Some(status) => format!("the CLI exited with status {status} and printed nothing"),
            None => "the CLI was stopped before it answered".to_string(),
        }
    })
}

// One probe at a time: callers waiting behind a read recheck the shared cache.
pub async fn read_lock(agent_id: &str) -> tokio::sync::MutexGuard<'static, ()> {
    static CODEX: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    static OTHER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    if agent_id == "codex" { CODEX.lock().await } else { OTHER.lock().await }
}

fn failures() -> &'static Mutex<HashMap<String, (Instant, String)>> {
    static FAILURES: OnceLock<Mutex<HashMap<String, (Instant, String)>>> = OnceLock::new();
    FAILURES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Failed reads are briefly shared too, preventing one spawn per waiting tab.
pub fn recent_failure(agent_id: &str) -> Option<String> {
    let failures = failures().lock().ok()?;
    let (at, error) = failures.get(agent_id)?;
    (at.elapsed() < REFRESH_FLOOR).then(|| error.clone())
}

pub fn remember_failure(agent_id: &str, error: &str) {
    if let Ok(mut failures) = failures().lock() {
        failures.insert(agent_id.to_string(), (Instant::now(), error.to_string()));
    }
}

type Cache = Mutex<HashMap<String, (Instant, u64, String)>>;

/// When the cached reading was obtained, in Unix milliseconds (not cache-hit time).
pub fn read_at(agent_id: &str) -> Option<u64> {
    cache().lock().ok()?.get(agent_id).map(|(_, at, _)| *at)
}

/// Keep a failed refresh's last successful reading, without renewing its age.
pub fn last_reading(agent_id: &str) -> Option<String> {
    cache().lock().ok()?.get(agent_id).map(|(_, _, raw)| raw.clone())
}

fn cache() -> &'static Cache {
    static CACHE: OnceLock<Cache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The last panel read for this agent, if it is younger than `max_age`.
pub fn cached_within(agent_id: &str, max_age: Duration) -> Option<String> {
    let cache = cache().lock().ok()?;
    let (at, _, text) = cache.get(agent_id)?;
    (at.elapsed() < max_age).then(|| text.clone())
}

/// The last panel read for this agent, if it is still inside `CACHE_TTL`.
pub fn cached(agent_id: &str) -> Option<String> {
    cached_within(agent_id, CACHE_TTL)
}

/// Keep a successful read for the next asker.
pub fn remember(agent_id: &str, text: &str) {
    if let Ok(mut failures) = failures().lock() { failures.remove(agent_id); }
    if let Ok(mut cache) = cache().lock() {
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default().as_millis() as u64;
        cache.insert(agent_id.to_string(), (Instant::now(), at, text.to_string()));
    }
}

/// Drop a cached read — what an explicit refresh does, so the button means
/// "ask the CLI again" rather than "show me the same minute-old answer".
pub fn forget(agent_id: &str) {
    if let Ok(mut cache) = cache().lock() {
        cache.remove(agent_id);
    }
}

// ---------------------------------------------------------------------------
// Antigravity: `agy usage --json`
// ---------------------------------------------------------------------------
//
// The envelope was seen from 1.5.29 against a stub of Google's endpoints with a
// made-up login: `command.data.groups[]` of `{name, description, buckets[]}`,
// each bucket `{name, remaining_fraction, reset_time}` with an unknown field
// *omitted* (the test below holds it). A real account's group and bucket names,
// and whether it sends `remaining_amount` or a tier, were never seen, and the
// shape is another program's. So this does not assume a layout: it walks the
// whole document for bucket-shaped objects (one that carries
// `remaining_fraction`, `remaining_amount`, or only a `reset_time` and nothing
// nested), whether they sit in an array or under a map key, and writes each as
// one line of the panel text `shared/usageReport.ts` already reads. Nothing
// from the document passes through except those lines: an account name or an
// e-mail address in it never reaches a phone.

/// Most buckets written; the rest are counted on one line.
const MAX_AGY_BUCKETS: usize = 24;
/// Most JSON nodes visited and deepest nesting walked.
const MAX_AGY_NODES: usize = 4000;
const MAX_AGY_DEPTH: usize = 8;
/// The answer is a few hundred bytes; past this it is not parsed at all.
const MAX_AGY_JSON: usize = 256 * 1024;
/// Longest label or tier, in characters. `usageReport.ts` reads a label of up
/// to 48 characters before the colon.
const MAX_AGY_LABEL: usize = 48;

/// What a signed-out `agy usage` is reported as, never its own words.
pub const SIGNED_OUT_MESSAGE: &str = "Antigravity is signed out; sign in again from Manage CLIs";

/// One bucket's line, or the one line said when the answer held none.
const AGY_UNRECOGNISED: &str = "Quota: no figures could be read from Antigravity's answer";

fn is_hidden_char(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
}

/// A name out of the document as one short plain line: no control or
/// bidirectional characters, no `:` (the reader splits label from figure on
/// it), whitespace collapsed, at most `MAX_AGY_LABEL` characters.
fn agy_label(raw: &str) -> String {
    let plain: String = raw
        .chars()
        .filter_map(|c| match c {
            ':' => Some('-'),
            c if c.is_whitespace() => Some(' '),
            c if is_hidden_char(c) => None,
            c => Some(c),
        })
        .collect();
    let words = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    words.chars().take(MAX_AGY_LABEL).collect::<String>().trim().to_string()
}

fn first_text<'a>(object: &'a serde_json::Map<String, serde_json::Value>, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| object.get(*key).and_then(serde_json::Value::as_str)).map(str::trim).filter(|s| !s.is_empty())
}

/// A number the document may spell as a JSON number or, for an int64, a string.
fn agy_number(value: &serde_json::Value) -> Option<f64> {
    match value {
        serde_json::Value::Number(n) => n.as_f64(),
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
    .filter(|v| v.is_finite())
}

fn trimmed_number(value: f64) -> String {
    let rounded = (value * 10.0).round() / 10.0;
    if rounded.fract() == 0.0 { format!("{rounded:.0}") } else { format!("{rounded:.1}") }
}

/// `reset_time` as the phrase `usageReport.ts` places on a clock, or `None`.
/// RFC 3339 (the protobuf JSON form) or Unix seconds / milliseconds.
fn agy_reset(value: &serde_json::Value) -> Option<String> {
    let at = match value {
        serde_json::Value::String(text) => chrono::DateTime::parse_from_rfc3339(text.trim()).ok()?.with_timezone(&chrono::Utc),
        serde_json::Value::Number(n) => {
            let n = n.as_i64()?;
            chrono::DateTime::from_timestamp(if n > 100_000_000_000 { n / 1000 } else { n }, 0)?
        }
        _ => return None,
    };
    Some(format!("{} (UTC)", at.format("%b %-d, %Y, %-I:%M%P")))
}

const AGY_NAME_KEYS: [&str; 5] = ["display_name", "displayName", "name", "model", "id"];

/// Whether `object` is a quota bucket: it carries a remaining figure, or a
/// reset time and nothing nested that could itself hold buckets.
fn is_agy_bucket(object: &serde_json::Map<String, serde_json::Value>) -> bool {
    if object.contains_key("remaining_fraction") || object.contains_key("remaining_amount") {
        return true;
    }
    object.contains_key("reset_time") && !object.iter().any(|(key, v)| key != "reset_time" && (v.is_array() || v.is_object()))
}

struct AgyWalk {
    nodes: usize,
    labels: Vec<String>,
    buckets: Vec<String>,
    skipped: usize,
}

impl AgyWalk {
    fn add(&mut self, object: &serde_json::Map<String, serde_json::Value>, key: Option<&str>, group: Option<&str>) {
        if self.buckets.len() >= MAX_AGY_BUCKETS {
            self.skipped += 1;
            return;
        }
        let own = first_text(object, &AGY_NAME_KEYS).or(key).map(agy_label).filter(|s| !s.is_empty());
        let label = match (group.map(agy_label).filter(|g| !g.is_empty()), own) {
            (Some(group), Some(own)) if group != own => agy_label(&format!("{group} / {own}")),
            (_, Some(own)) => own,
            (Some(group), None) => group,
            (None, None) => "Quota".to_string(),
        };
        // One label per meter: the views key their rows by it.
        let label = (1usize..)
            .map(|n| if n == 1 { label.clone() } else { agy_label(&format!("{} ({n})", label.chars().take(MAX_AGY_LABEL - 5).collect::<String>())) })
            .find(|candidate| !self.labels.contains(candidate))
            .unwrap_or(label);
        self.labels.push(label.clone());
        let fraction = object.get("remaining_fraction").and_then(agy_number).filter(|f| (0.0..=1.0).contains(f));
        let amount = object.get("remaining_amount").and_then(agy_number).filter(|a| *a >= 0.0);
        let reset = object.get("reset_time").and_then(agy_reset).map(|at| format!(" · resets {at}")).unwrap_or_default();
        // A missing figure is a note, never 0 % or 100 %.
        let figure = match (fraction, amount) {
            (Some(f), _) => format!("{}% used", trimmed_number((1.0 - f) * 100.0)),
            (None, Some(a)) => format!("{} remaining", trimmed_number(a)),
            (None, None) => "no figure".to_string(),
        };
        self.buckets.push(format!("{label}: {figure}{reset}"));
    }

    fn visit(&mut self, value: &serde_json::Value, depth: usize, key: Option<&str>, group: Option<&str>) {
        self.nodes += 1;
        if self.nodes > MAX_AGY_NODES || depth > MAX_AGY_DEPTH {
            return;
        }
        match value {
            serde_json::Value::Object(object) if is_agy_bucket(object) => self.add(object, key, group),
            serde_json::Value::Object(object) => {
                // The root's own name is the account's, not a group's.
                let named = first_text(object, &["display_name", "displayName", "name"]).filter(|_| depth > 0);
                let group = named.or(group);
                for (child_key, child) in object {
                    self.visit(child, depth + 1, Some(child_key), group);
                }
            }
            serde_json::Value::Array(items) => {
                for item in items {
                    self.visit(item, depth + 1, None, group);
                }
            }
            _ => {}
        }
    }
}

/// The account tier the document names near its root, if any.
fn agy_tier(root: &serde_json::Value) -> Option<String> {
    const KEYS: [&str; 6] = ["tier", "current_tier", "account_tier", "user_tier", "plan", "plan_name"];
    let object = root.as_object()?;
    let nested = ["account", "user"].iter().find_map(|key| object.get(*key).and_then(serde_json::Value::as_object));
    [Some(object), nested].into_iter().flatten().find_map(|object| {
        KEYS.iter().find_map(|key| match object.get(*key)? {
            serde_json::Value::String(text) => Some(text.as_str()),
            serde_json::Value::Object(tier) => first_text(tier, &["display_name", "displayName", "name"]),
            _ => None,
        })
    })
    .map(agy_label)
    .filter(|label| !label.is_empty())
}

/// The panel text for `agy usage --json`'s stdout. Never fails on a shape it
/// does not know: an answer with no recognisable bucket becomes one fixed
/// line, which the reader files under `unparsed`.
pub fn antigravity_panel(stdout: &str) -> String {
    let Some(root) = (stdout.len() <= MAX_AGY_JSON)
        .then(|| serde_json::from_str::<serde_json::Value>(stdout.trim()).ok())
        .flatten()
    else {
        return AGY_UNRECOGNISED.to_string();
    };
    let mut walk = AgyWalk { nodes: 0, labels: Vec::new(), buckets: Vec::new(), skipped: 0 };
    walk.visit(&root, 0, None, None);
    if walk.buckets.is_empty() {
        return AGY_UNRECOGNISED.to_string();
    }
    let mut lines = Vec::new();
    if let Some(tier) = agy_tier(&root) {
        lines.push(format!("Plan: {tier}"));
    }
    lines.extend(walk.buckets);
    if walk.skipped > 0 {
        lines.push(format!("More buckets: {} not shown", walk.skipped));
    }
    lines.join("\n")
}

/// One finished `agy usage --json` run: the panel, or why there is none as a
/// fixed code and the message to show. A signed-out CLI is `signed_out` with
/// [`SIGNED_OUT_MESSAGE`], never its own text.
pub fn antigravity_outcome(stdout: &str, stderr: &str, code: Option<i32>) -> Result<String, (&'static str, String)> {
    if code == Some(0) {
        return Ok(antigravity_panel(stdout));
    }
    let said = format!("{stderr}\n{stdout}").to_lowercase();
    if said.contains("sign in") || said.contains("not signed in") || said.contains("log in") || said.contains("login") {
        return Err(("signed_out", SIGNED_OUT_MESSAGE.to_string()));
    }
    Err(("cli_error", report_text("", stderr, code).unwrap_err()))
}

/// Read a bounded JSON-RPC reply, ignoring notifications but refusing errors.
async fn codex_reply<R: tokio::io::AsyncBufRead + Unpin>(reader: &mut R, id: u64) -> Result<serde_json::Value, String> {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt};
    // Bound both individual messages and the total notification stream.
    for _ in 0..64 {
        let mut line = Vec::new();
        let n = (&mut *reader).take(64 * 1024 + 1).read_until(b'\n', &mut line).await
            .map_err(|_| "cannot read Codex account limits".to_string())?;
        if n == 0 || n > 64 * 1024 {
            return Err("Codex account limits reply is missing or too large".into());
        }
        let value: serde_json::Value = serde_json::from_slice(&line)
            .map_err(|_| "invalid Codex account limits reply".to_string())?;
        if value.get("id").and_then(serde_json::Value::as_u64) != Some(id) { continue; }
        if value.get("error").is_some() {
            // Do not forward server diagnostics: they may contain credentials or paths.
            return Err("Codex could not read account limits; check its ChatGPT sign-in".into());
        }
        return value.get("result").cloned().ok_or_else(|| "missing Codex result".into());
    }
    Err("too many Codex notifications before account limits".into())
}

async fn codex_exchange<R, W>(reader: &mut R, writer: &mut W) -> Result<String, String>
where R: tokio::io::AsyncBufRead + Unpin, W: tokio::io::AsyncWrite + Unpin {
    use tokio::io::AsyncWriteExt;
    let initialize = serde_json::json!({"id": 0, "method": "initialize", "params": {
        "clientInfo": {"name": crate::brand::SLUG, "version": env!("CARGO_PKG_VERSION")}
    }});
    writer.write_all(format!("{initialize}\n").as_bytes()).await.map_err(|_| "cannot initialize Codex".to_string())?;
    writer.flush().await.map_err(|_| "cannot initialize Codex".to_string())?;
    codex_reply(reader, 0).await?;
    writer.write_all(b"{\"method\":\"initialized\"}\n{\"id\":1,\"method\":\"account/rateLimits/read\"}\n")
        .await.map_err(|_| "cannot request Codex account limits".to_string())?;
    writer.flush().await.map_err(|_| "cannot request Codex account limits".to_string())?;
    codex_panel(&codex_reply(reader, 1).await?)
}

/// Normalize only the account-wide Codex bucket to the existing usage panel
/// contract. Missing windows remain missing; other model buckets never substitute.
pub fn codex_panel(result: &serde_json::Value) -> Result<String, String> {
    let limits = result.pointer("/rateLimitsByLimitId/codex")
        .or_else(|| result.get("rateLimits").filter(|v| {
            v.get("limitId").and_then(serde_json::Value::as_str).is_none_or(|id| id == "codex")
        })).ok_or_else(|| "Codex returned no account limits".to_string())?;
    let mut lines = Vec::new();
    for (key, fallback_session) in [("primary", true), ("secondary", false)] {
        let Some(window) = limits.get(key) else { continue };
        let Some(used) = window.get("usedPercent").and_then(serde_json::Value::as_f64).filter(|v| v.is_finite()) else { continue };
        let session = window.get("windowDurationMins").and_then(serde_json::Value::as_u64)
            .map_or(fallback_session, |minutes| minutes <= 24 * 60);
        let label = if session { "Current session" } else { "Current week" };
        let reset = window.get("resetsAt").and_then(serde_json::Value::as_i64)
            .and_then(|at| chrono::DateTime::from_timestamp(at, 0))
            .map(|at| format!(" · resets {} (UTC)", at.format("%b %-d, %Y, %-I:%M%P")))
            .unwrap_or_default();
        lines.push(format!("{label}: {}% used{reset}", used.clamp(0.0, 100.0)));
    }
    if lines.is_empty() { Err("Codex returned no account limit windows".into()) } else { Ok(lines.join("\n")) }
}

/// Start only the account RPC surface in the prepared probe home. Bound the
/// exchange, then kill and reap the server on success, failure and timeout.
pub async fn read_codex_limits(cmd: &mut tokio::process::Command) -> Result<String, String> {
    let mut child = cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null())
        .kill_on_drop(true).spawn().map_err(|_| "cannot start Codex account limits reader".to_string())?;
    let result = tokio::time::timeout(USAGE_TIMEOUT, async {
        let mut writer = child.stdin.take().ok_or("missing Codex stdin")?;
        let mut reader = tokio::io::BufReader::new(child.stdout.take().ok_or("missing Codex stdout")?);
        codex_exchange(&mut reader, &mut writer).await
    }).await.unwrap_or_else(|_| Err("Codex account limits request timed out".into()));
    let _ = child.kill().await;
    let _ = child.wait().await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_limits_keep_partial_windows_and_select_the_account_bucket() {
        let result = serde_json::json!({
            "rateLimits": {"limitId": "other", "primary": {"usedPercent": 99}},
            "rateLimitsByLimitId": {"codex": {
                "primary": {"usedPercent": 12.5, "windowDurationMins": 300, "resetsAt": 1795003200i64},
                "secondary": null
            }}
        });
        assert_eq!(codex_panel(&result).unwrap(), "Current session: 12.5% used · resets Nov 18, 2026, 12:00pm (UTC)");
        assert!(codex_panel(&serde_json::json!({"rateLimits": {"primary": null, "secondary": null}})).is_err());
        assert!(codex_panel(&serde_json::json!({"rateLimits": {"limitId": "other", "primary": {"usedPercent": 99}}})).is_err());
        let week = serde_json::json!({"rateLimits": {"primary": {"usedPercent": 104, "windowDurationMins": 10080}}});
        assert_eq!(codex_panel(&week).unwrap(), "Current week: 100% used");
    }

    #[tokio::test]
    async fn codex_handshake_reads_limits_without_starting_a_thread_or_turn() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let (client, server) = tokio::io::duplex(8192);
        let (client_read, mut client_write) = tokio::io::split(client);
        let (server_read, mut server_write) = tokio::io::split(server);
        let fake_server = async move {
            let mut reader = BufReader::new(server_read);
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            let request: serde_json::Value = serde_json::from_str(&line).unwrap();
            assert_eq!(request["method"], "initialize");
            server_write.write_all(b"{\"id\":0,\"result\":{}}\n").await.unwrap();
            line.clear();
            reader.read_line(&mut line).await.unwrap();
            assert_eq!(serde_json::from_str::<serde_json::Value>(&line).unwrap()["method"], "initialized");
            line.clear();
            reader.read_line(&mut line).await.unwrap();
            assert_eq!(serde_json::from_str::<serde_json::Value>(&line).unwrap(), serde_json::json!({"id":1,"method":"account/rateLimits/read"}));
            server_write.write_all(b"{\"method\":\"account/updated\",\"params\":{}}\n{\"id\":1,\"result\":{\"rateLimits\":{\"primary\":{\"usedPercent\":25},\"secondary\":{\"usedPercent\":80}}}}\n").await.unwrap();
        };
        let read = async { codex_exchange(&mut BufReader::new(client_read), &mut client_write).await };
        let (result, ()) = tokio::join!(read, fake_server);
        assert_eq!(result.unwrap(), "Current session: 25% used\nCurrent week: 80% used");
    }

    #[tokio::test]
    async fn codex_errors_and_unbounded_output_never_become_a_usage_reading() {
        for body in [
            "{\"id\":1,\"error\":{\"message\":\"private details\"}}\n".to_string(),
            "x".repeat(64 * 1024 + 1),
            "not JSON\n".to_string(),
            String::new(),
        ] {
            let error = codex_reply(&mut body.as_bytes(), 1).await.unwrap_err();
            assert!(!error.contains("private details"));
        }
    }

    #[test]
    fn a_failed_refresh_preserves_the_successful_reading_and_its_age() {
        remember("stale-test", "Current session: 42% used");
        let read_at = read_at("stale-test").unwrap();
        remember_failure("stale-test", "offline");
        assert_eq!(recent_failure("stale-test").as_deref(), Some("offline"));
        assert_eq!(last_reading("stale-test").as_deref(), Some("Current session: 42% used"));
        assert_eq!(super::read_at("stale-test"), Some(read_at));
        remember("stale-test", "Current session: 43% used");
        assert!(recent_failure("stale-test").is_none());
        forget("stale-test");
    }


    #[test]
    fn antigravity_buckets_read_flat_grouped_and_keyed() {
        let flat = r#"{"tier":"Pro","buckets":[
            {"display_name":"Gemini 3.1 Pro","remaining_fraction":0.25,"reset_time":"2026-12-12T18:30:00Z"},
            {"display_name":"Claude: Sonnet","remaining_amount":"42"}]}"#;
        assert_eq!(
            antigravity_panel(flat),
            "Plan: Pro\nGemini 3.1 Pro: 75% used · resets Dec 12, 2026, 6:30pm (UTC)\nClaude- Sonnet: 42 remaining"
        );
        let grouped = r#"{"groups":[{"display_name":"Gemini","buckets":[
            {"display_name":"Flash","remaining_fraction":0.999},{"display_name":"Gemini","remaining_fraction":0}]}]}"#;
        assert_eq!(antigravity_panel(grouped), "Gemini / Flash: 0.1% used\nGemini: 100% used");
        // A map keyed by the bucket's name, as the status-line payload keeps its quota.
        let keyed = r#"{"quota":{"flash":{"remaining_fraction":0.5,"reset_time":1795003200}}}"#;
        assert_eq!(antigravity_panel(keyed), "flash: 50% used · resets Nov 18, 2026, 12:00pm (UTC)");
    }

    /// What agy 1.5.29 printed for a stubbed account; only the names are made up.
    #[test]
    fn the_antigravity_envelope_of_1_5_29_reads_as_one_line_per_bucket() {
        let seen = r#"{"conversation_id":"","status":"SUCCESS","response":"Gemini\tFive Hour Limit\t50%\t2026-12-12T18:30:00Z\n","duration_seconds":0,"num_turns":0,"usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0},"command":{"name":"usage","data":{"groups":[
            {"name":"Gemini","description":"d1","buckets":[{"name":"Five Hour Limit","remaining_fraction":0.5,"reset_time":"2026-12-12T18:30:00Z"},{"name":"Weekly Limit","reset_time":"2026-12-15T18:30:00Z"}]},
            {"name":"Claude and GPT","buckets":[{"name":"Weekly Limit","remaining_fraction":0,"reset_time":"2026-12-15T18:30:00Z"},{"name":"Five Hour Limit","remaining_fraction":1}]}]}}}"#;
        assert_eq!(
            antigravity_panel(seen),
            "Gemini / Five Hour Limit: 50% used · resets Dec 12, 2026, 6:30pm (UTC)\n\
             Gemini / Weekly Limit: no figure · resets Dec 15, 2026, 6:30pm (UTC)\n\
             Claude and GPT / Weekly Limit: 100% used · resets Dec 15, 2026, 6:30pm (UTC)\n\
             Claude and GPT / Five Hour Limit: 0% used"
        );
    }

    #[test]
    fn an_antigravity_bucket_without_a_figure_is_never_zero_or_full() {
        let missing = r#"{"buckets":[{"display_name":"Pro","reset_time":"2026-12-12T18:30:00Z"},
            {"display_name":"Odd","remaining_fraction":7},{"display_name":"Neg","remaining_amount":-3}]}"#;
        let panel = antigravity_panel(missing);
        assert_eq!(
            panel,
            "Pro: no figure · resets Dec 12, 2026, 6:30pm (UTC)\nOdd: no figure\nNeg: no figure"
        );
        assert!(!panel.contains("0%") && !panel.contains("100%"));
    }

    #[test]
    fn an_unrecognised_antigravity_answer_says_so_and_leaks_nothing() {
        for body in ["", "not json", "[]", r#"{"account":{"email":"someone@example.org"},"buckets":[]}"#, "{\"a\":{\"b\":1}}"] {
            let panel = antigravity_panel(body);
            assert_eq!(panel, AGY_UNRECOGNISED);
            assert!(!panel.contains("example.org"));
        }
        let account = r#"{"account":{"email":"someone@example.org"},"buckets":[{"remaining_fraction":0.5}]}"#;
        assert_eq!(antigravity_panel(account), "Quota: 50% used");
    }

    #[test]
    fn antigravity_labels_are_one_plain_bounded_line() {
        let hostile = serde_json::json!({"buckets": [{
            "display_name": format!("a\u{202e}b\nc\u{0}d: {}", "x".repeat(200)),
            "remaining_fraction": 0.5
        }]});
        let panel = antigravity_panel(&hostile.to_string());
        assert_eq!(panel.lines().count(), 1);
        let label = panel.split(": ").next().unwrap();
        assert!(label.chars().count() <= MAX_AGY_LABEL);
        assert!(!panel.contains('\u{202e}') && !panel.contains('\u{0}'));
        assert!(panel.starts_with("ab cd- xxx"));
    }

    #[test]
    fn antigravity_buckets_of_one_name_get_distinct_labels() {
        let twin = r#"{"buckets":[{"display_name":"Pro","remaining_fraction":0.5},{"display_name":"Pro","remaining_fraction":0.2}]}"#;
        assert_eq!(antigravity_panel(twin), "Pro: 50% used\nPro (2): 80% used");
    }

    #[test]
    fn an_antigravity_answer_is_bounded() {
        let many: Vec<_> = (0..40).map(|i| serde_json::json!({"display_name": format!("m{i}"), "remaining_fraction": 0.5})).collect();
        let panel = antigravity_panel(&serde_json::json!({ "buckets": many }).to_string());
        assert_eq!(panel.lines().count(), MAX_AGY_BUCKETS + 1);
        assert!(panel.ends_with("More buckets: 16 not shown"));
        let flood = format!("{{\"x\":\"{}\"}}", "y".repeat(MAX_AGY_JSON));
        assert_eq!(antigravity_panel(&flood), AGY_UNRECOGNISED);
        let deep = format!("{}{{\"remaining_fraction\":0.5}}{}", "{\"a\":".repeat(30), "}".repeat(30));
        assert_eq!(antigravity_panel(&deep), AGY_UNRECOGNISED);
    }

    #[test]
    fn antigravity_signed_out_is_a_fixed_code_never_its_own_words() {
        let stderr = "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n";
        let (code, message) = antigravity_outcome("", stderr, Some(1)).unwrap_err();
        assert_eq!(code, "signed_out");
        assert_eq!(message, SIGNED_OUT_MESSAGE);
        let (code, message) = antigravity_outcome("", "dial tcp /home/u/.gemini: refused", Some(2)).unwrap_err();
        assert_eq!(code, "cli_error");
        assert!(message.contains("refused"));
        assert_eq!(antigravity_outcome("{\"buckets\":[{\"remaining_fraction\":1}]}", "", Some(0)).unwrap(), "Quota: 0% used");
    }

    #[test]
    fn the_antigravity_panel_reads_as_meters_in_the_shared_reader_format() {
        // The reader's own grammar (`shared/usageReport.ts`): `<label>: N% used · resets <phrase>`.
        let panel = antigravity_panel(r#"{"buckets":[{"display_name":"Pro","remaining_fraction":0.4,"reset_time":"2026-12-12T18:30:00Z"}]}"#);
        assert!(panel.contains("Pro: 60% used · resets Dec 12, 2026, 6:30pm (UTC)"));
    }

    #[test]
    fn usage_recipes_do_not_start_a_model_turn() {
        assert_eq!(
            usage_argv("claude").unwrap(),
            vec!["-p", "/usage", "--output-format", "json"]
        );
        assert!(is_supported("claude"));
        assert_eq!(usage_argv("codex").unwrap(), vec!["app-server", "--listen", "stdio://"]);
        assert!(is_supported("codex"));
        // Antigravity: the quota read-out, no prompt and no `-p`.
        assert_eq!(usage_argv("antigravity").unwrap(), vec!["usage", "--json"]);
        assert!(is_supported("antigravity"));
        assert!(!is_supported("gemini"));
    }

    #[test]
    fn ansi_sequences_go_and_the_panel_stays() {
        assert_eq!(strip_ansi("\u{1b}[1mCurrent session\u{1b}[0m: 71%"), "Current session: 71%");
        assert_eq!(strip_ansi("\u{1b}]0;title\u{7}week"), "week");
        assert_eq!(strip_ansi("\u{1b}]8;;http://x\u{1b}\\link"), "link");
        // Box drawing is the panel, not decoration to remove.
        assert_eq!(strip_ansi("│ 71% │\r\n"), "│ 71% │\n");
    }

    #[test]
    fn the_envelope_result_is_the_panel() {
        let stdout = r#"{"type":"result","is_error":false,"num_turns":0,"result":"Current session: 71% used"}"#;
        assert_eq!(
            report_text(stdout, "", Some(0)).unwrap(),
            "Current session: 71% used"
        );
    }

    #[test]
    fn an_error_envelope_reports_the_clis_own_complaint() {
        let stdout = r#"{"type":"result","is_error":true,"result":"/status isn't available in this environment"}"#;
        assert_eq!(
            report_text(stdout, "", Some(0)).unwrap_err(),
            "/status isn't available in this environment"
        );
    }

    #[test]
    fn a_cli_that_drops_the_envelope_is_still_readable() {
        assert_eq!(
            report_text("Current week: 38% used\n", "", Some(0)).unwrap(),
            "Current week: 38% used"
        );
    }

    #[test]
    fn a_silent_failure_names_the_exit_status() {
        assert_eq!(
            report_text("", "", Some(1)).unwrap_err(),
            "the CLI exited with status 1 and printed nothing"
        );
        assert_eq!(
            report_text("", "not logged in", Some(1)).unwrap_err(),
            "not logged in"
        );
        assert_eq!(
            report_text("", "", None).unwrap_err(),
            "the CLI was stopped before it answered"
        );
    }

    #[test]
    fn a_run_that_prints_a_book_is_cut_and_says_so() {
        let flood = format!(r#"{{"result":"{}"}}"#, "x".repeat(MAX_USAGE_TEXT * 2));
        let text = report_text(&flood, "", Some(0)).unwrap();
        assert!(text.len() <= MAX_USAGE_TEXT + 4);
        assert!(text.ends_with('…'));
    }

    #[test]
    fn a_remembered_read_is_reused_until_it_is_forgotten() {
        remember("test-agent", "Current session: 5% used");
        assert_eq!(cached("test-agent").as_deref(), Some("Current session: 5% used"));
        forget("test-agent");
        assert!(cached("test-agent").is_none());
    }

    #[test]
    fn the_refresh_floor_is_shorter_than_the_cache_it_bypasses() {
        // A refresh that consulted the same window as a plain read could never
        // reach the CLI; one with no floor at all would spawn per tap.
        assert!(REFRESH_FLOOR < CACHE_TTL);
        remember("floor-agent", "fresh");
        assert!(cached_within("floor-agent", REFRESH_FLOOR).is_some());
        assert!(cached_within("floor-agent", Duration::from_nanos(1)).is_none());
        forget("floor-agent");
    }
}
