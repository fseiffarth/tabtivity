//! The native print manager: which printers this machine can reach, what is
//! queued on them, and the few actions a queue is worth opening for.
//!
//! It replaces the `print_manager` *global app* slot — the button that launched
//! whatever external printer GUI the user had configured — for the reason the
//! mail/calendar/file-manager roles were retired before it: the thing behind the
//! button is a list and a handful of verbs, and Tabtivity can render a list.
//!
//! Two backends, picked by target OS, both **read-only by default**:
//!
//!  - **CUPS** (Linux, macOS): `lpstat`/`lpq` to read, `cancel`/`lpoptions`/
//!    `cupsenable`/`cupsdisable`/`lp` to act. Every read runs with `LC_ALL=C`,
//!    because these tools translate their output — "is idle" becomes "ist im
//!    Leerlauf" under a German locale and every parser here would go blind.
//!  - **Windows**: one PowerShell script per read, returning JSON.
//!
//! Three rules the whole module keeps:
//!
//!  1. **Nothing is spawned through a shell.** Names reach `Command` as argv
//!     entries, so a printer called `; rm -rf ~` is a printer with a silly name
//!     and not a command. The Windows path is the exception that proves it — a
//!     PowerShell script *is* a string — so every name interpolated there goes
//!     through [`crate::quote::powershell`] after [`check_printer_name`] has already refused the
//!     characters that make quoting interesting.
//!  2. **Every read is capped in time** ([`run_capped`]). `lpstat` talks to a
//!     CUPS server that may be a machine on the other end of a dead VPN, and it
//!     waits; a Tauri command that waits with it takes the window down with it.
//!     Hence the cap *and* `spawn_blocking`.
//!  3. **A missing print system is a state, not an error.** No `lpstat` on PATH
//!     (a container, a minimal install) resolves to `supported: false` plus a
//!     sentence, so the pane says what is wrong instead of rendering an empty
//!     table that reads as "no printers".

use std::collections::HashMap;
use std::time::Duration;
#[cfg(not(target_os = "windows"))]
use std::time::Instant;

use serde::Serialize;

/// How long any single probe/action may take before it is killed. Generous
/// enough for a cold CUPS daemon, short enough that a wedged one is a message
/// on screen rather than a pane that never resolves.
const RUN_TIMEOUT: Duration = Duration::from_secs(8);

/// One printer as the pane renders it. Every string is best-effort: a field the
/// print system did not report stays empty and the row simply omits it, rather
/// than showing a placeholder that looks like a reading.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct PrinterInfo {
    pub name: String,
    pub description: String,
    pub location: String,
    /// `idle` | `printing` | `stopped` | `unknown` — a small closed set the
    /// frontend tones by; anything unrecognized degrades to `unknown`, never to
    /// a healthy-looking value.
    pub state: String,
    /// The reason line a stopped printer carries ("(paused)", "Out of paper").
    pub state_message: String,
    /// Whether the queue accepts new jobs. A printer can be *stopped* but still
    /// accepting (jobs pile up), which is exactly the state a user opens a print
    /// manager to discover, so the two are separate fields rather than one.
    pub accepting: bool,
    pub is_default: bool,
}

/// One queued job.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct PrintJob {
    /// The id the print system cancels by: `Printer-42` on CUPS, the plain
    /// number on Windows. Passed back verbatim to [`print_job_cancel`].
    pub id: String,
    /// The numeric part, used to join a CUPS job to its `lpq` title.
    pub number: u32,
    pub printer: String,
    pub user: String,
    /// The document name. CUPS does not report it in `lpstat -o` at all, so it
    /// is joined in from `lpq -a`; a job whose title could not be recovered
    /// shows its id instead of a blank row.
    pub title: String,
    pub size_bytes: u64,
    /// As reported, unparsed: CUPS prints a locale-formatted timestamp and
    /// re-deriving an epoch from it would be a second parser to get wrong.
    pub submitted: String,
    /// `printing` | `pending` | `held` | `unknown`.
    pub state: String,
    /// Pages the print system has passed on to the printer so far — not sheets
    /// out of it: once a page is sent the paper can lag behind. `None` when the
    /// print system does not say (see [`ipp_job_progress`]).
    pub pages_done: Option<u32>,
    /// The job's page count, when the print system knows it.
    pub pages_total: Option<u32>,
    /// Seconds since the job started printing, measured on the print server's
    /// own clock at both ends, so a skewed remote clock cannot bend it.
    pub printing_secs: Option<u64>,
}

/// One whole reading of the machine's print system — printers *and* jobs in a
/// single command, because they are polled together and two commands would make
/// the pane show a job on a printer it has not listed yet.
#[derive(Debug, Clone, Default, Serialize)]
pub struct PrintSnapshot {
    /// False when there is no usable print system here. The pane renders `note`
    /// instead of an empty table.
    pub supported: bool,
    /// `cups` | `windows` | `none`.
    pub backend: String,
    pub default_printer: Option<String>,
    pub printers: Vec<PrinterInfo>,
    pub jobs: Vec<PrintJob>,
    /// A sentence for the user when something is off (no tooling, a probe that
    /// timed out). Empty on a clean read.
    pub note: String,
}

// ── Process plumbing ─────────────────────────────────────────────────────────

/// Run `bin args…` with a hard time cap, returning `(ok, stdout, stderr)`.
///
/// Through [`git_bounded::run`] (both pipes drained on threads, the whole
/// subtree stopped at the cap) so a child that fills a pipe buffer cannot
/// deadlock the cap on a healthy machine with many printers. `LC_ALL=C`/`LANG=C`
/// are set on every call because the parsers below read English CUPS output.
fn run_capped(bin: &str, args: &[&str]) -> Result<(bool, String, String), String> {
    use crate::services::git_bounded::{self, Opts, RunError};
    let mut cmd = crate::paths::command_no_window(bin);
    cmd.args(args).env("LC_ALL", "C").env("LANG", "C");
    let opts = Opts { timeout: Some(RUN_TIMEOUT), no_precheck: true, ..Opts::default() };
    let ran = git_bounded::run(&mut cmd, opts).map_err(|e| match e {
        RunError::TimedOut(_) => format!(
            "{bin} did not answer within {}s — the print server may be unreachable",
            RUN_TIMEOUT.as_secs()
        ),
        e => format!("{bin}: {e}"),
    })?;
    let out = ran.output;
    Ok((
        out.status.success(),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    ))
}

/// The message an action reports when the tool ran but refused. CUPS says what
/// it means on stderr ("Forbidden", "Operation was not allowed") and that text
/// is the one thing the user can act on, so it is passed through rather than
/// replaced with a generic failure.
fn action_error(bin: &str, ok: bool, out: String, err: String) -> Result<(), String> {
    if ok {
        return Ok(());
    }
    let msg = err.trim();
    let msg = if msg.is_empty() { out.trim() } else { msg };
    Err(if msg.is_empty() {
        format!("{bin} failed")
    } else {
        msg.to_string()
    })
}

/// Printer names come from the frontend, which got them from us — but a
/// destination can also be typed into the CUPS default field, and the Windows
/// backend interpolates the name into a *script*. So the shape is checked once,
/// here, before any of that: printable, no quotes/backticks/`$`/`;`/newlines,
/// bounded length. CUPS itself forbids space, `/` and `#` in a queue name;
/// Windows printer names routinely contain spaces, so space is allowed and the
/// stricter CUPS rule is left to CUPS.
fn check_printer_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 128 {
        return Err("that is not a printer name".into());
    }
    let bad = |c: char| {
        c.is_control()
            || matches!(
                c,
                '\'' | '"' | '`' | '$' | ';' | '|' | '&' | '\\' | '<' | '>'
            )
    };
    if name.chars().any(bad) {
        return Err("that is not a printer name".into());
    }
    Ok(())
}

/// A CUPS job id (`Printer-42`) or a bare number, as handed back from a
/// snapshot. Same argument as [`check_printer_name`], same closed shape.
fn check_job_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 160 {
        return Err("that is not a job id".into());
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '@'))
    {
        return Err("that is not a job id".into());
    }
    Ok(())
}

// ── CUPS parsers (pure) ──────────────────────────────────────────────────────

/// Parse `lpstat -l -p` (English). Header lines look like
/// `printer Office is idle.  enabled since …`, followed by indented detail
/// lines; a stopped printer's header ends in `-` and carries its reason on the
/// next indented line.
pub fn parse_lpstat_printers(out: &str) -> Vec<PrinterInfo> {
    let mut printers: Vec<PrinterInfo> = Vec::new();
    // Set after a `disabled since … -` header: the next unlabelled indented
    // line is that printer's reason, not scenery.
    let mut expect_reason = false;

    for line in out.lines() {
        if let Some(rest) = line.strip_prefix("printer ") {
            expect_reason = false;
            let mut it = rest.splitn(2, ' ');
            let name = it.next().unwrap_or("").trim().to_string();
            if name.is_empty() {
                continue;
            }
            let tail = it.next().unwrap_or("");
            let lower = tail.to_ascii_lowercase();
            let state = if lower.contains("disabled") {
                "stopped"
            } else if lower.contains("printing") {
                "printing"
            } else if lower.contains("is idle") {
                "idle"
            } else {
                "unknown"
            };
            // `… since <date> -` means the reason follows on its own line.
            expect_reason = tail.trim_end().ends_with('-');
            printers.push(PrinterInfo {
                name,
                state: state.to_string(),
                // Absent an `lpstat -a` reading, assume the queue accepts —
                // that is the overwhelmingly common case and the accepting
                // pass overwrites it when it succeeds.
                accepting: true,
                ..Default::default()
            });
            continue;
        }
        if !line.starts_with([' ', '\t']) {
            expect_reason = false;
            continue;
        }
        let Some(current) = printers.last_mut() else {
            continue;
        };
        let body = line.trim();
        if body.is_empty() {
            continue;
        }
        if let Some(value) = body.strip_prefix("Description:") {
            current.description = value.trim().to_string();
        } else if let Some(value) = body.strip_prefix("Location:") {
            current.location = value.trim().to_string();
        } else if expect_reason {
            current.state_message = body.to_string();
            expect_reason = false;
        }
    }
    printers
}

/// Parse `lpstat -d`: `system default destination: Office`, or a line saying
/// there is none.
pub fn parse_lpstat_default(out: &str) -> Option<String> {
    out.lines()
        .find_map(|line| line.split_once("destination:"))
        .map(|(_, name)| name.trim().to_string())
        .filter(|name| !name.is_empty())
}

/// Parse `lpstat -a`: `Office accepting requests since …` /
/// `Office not accepting requests since …`.
pub fn parse_lpstat_accepting(out: &str) -> HashMap<String, bool> {
    let mut map = HashMap::new();
    for line in out.lines() {
        let Some((name, rest)) = line.trim_end().split_once(' ') else {
            continue;
        };
        if !rest.contains("accepting requests") {
            continue;
        }
        map.insert(name.to_string(), !rest.trim_start().starts_with("not "));
    }
    map
}

/// Parse `lpstat -o`:
/// `Office-42   alice     14336   Mon 28 Jul 2026 09:12:00 AM CEST`.
///
/// Split on whitespace for the first three fields only — the timestamp contains
/// spaces and is kept whole, because re-formatting a locale-formatted date is a
/// second thing to get wrong for no gain.
pub fn parse_lpstat_jobs(out: &str) -> Vec<PrintJob> {
    let mut jobs = Vec::new();
    for line in out.lines() {
        if line.starts_with([' ', '\t']) || line.trim().is_empty() {
            continue;
        }
        let mut it = line.split_whitespace();
        let (Some(id), Some(user), Some(size)) = (it.next(), it.next(), it.next()) else {
            continue;
        };
        let Ok(size_bytes) = size.parse::<u64>() else {
            continue; // Not a job line (a heading, an error message).
        };
        let (printer, number) = split_cups_job_id(id);
        jobs.push(PrintJob {
            id: id.to_string(),
            number,
            printer,
            user: user.to_string(),
            title: String::new(),
            size_bytes,
            submitted: it.collect::<Vec<_>>().join(" "),
            state: "pending".to_string(),
            ..Default::default()
        });
    }
    jobs
}

/// `Office-42` → (`Office`, 42). A printer name may itself contain `-`, so the
/// split is on the LAST one, and only when what follows is a number.
fn split_cups_job_id(id: &str) -> (String, u32) {
    match id.rsplit_once('-') {
        Some((printer, num)) => match num.parse::<u32>() {
            Ok(n) => (printer.to_string(), n),
            Err(_) => (id.to_string(), 0),
        },
        None => (id.to_string(), 0),
    }
}

/// What `lpq -a` adds that `lpstat -o` cannot: the document name, and whether a
/// job is the active one. Returns job number → (title, state).
///
/// The file column can contain spaces, so the line is parsed from BOTH ends:
/// rank/owner/job from the left, `<n> bytes` from the right, and everything
/// between is the document name.
pub fn parse_lpq_titles(out: &str) -> HashMap<u32, (String, String)> {
    let mut map = HashMap::new();
    for line in out.lines() {
        let line = line.trim_end();
        if line.trim().is_empty() || line.starts_with("Rank") {
            continue;
        }
        let mut it = line.split_whitespace();
        let (Some(rank), Some(_owner), Some(job)) = (it.next(), it.next(), it.next()) else {
            continue;
        };
        let Ok(number) = job.parse::<u32>() else {
            continue; // A status line ("Office is ready and printing").
        };
        // Strip the trailing "<size> bytes" to leave the file column.
        let rest: Vec<&str> = it.collect();
        let title = match rest.split_last() {
            Some((last, head)) if last.eq_ignore_ascii_case("bytes") => match head.split_last() {
                Some((_size, name)) => name.join(" "),
                None => String::new(),
            },
            _ => rest.join(" "),
        };
        let state = match rank.to_ascii_lowercase().as_str() {
            "active" => "printing",
            "hold" | "held" => "held",
            _ => "pending",
        };
        map.insert(number, (title, state.to_string()));
    }
    map
}

/// Join the two CUPS readings: titles and the active/held state come from
/// `lpq`, everything else from `lpstat`. A job `lpq` never mentioned keeps its
/// id as a title, so no row is blank.
#[cfg(any(not(target_os = "windows"), test))]
fn merge_cups_jobs(
    mut jobs: Vec<PrintJob>,
    titles: &HashMap<u32, (String, String)>,
) -> Vec<PrintJob> {
    for job in &mut jobs {
        if let Some((title, state)) = titles.get(&job.number) {
            if !title.is_empty() {
                job.title = title.clone();
            }
            job.state = state.clone();
        }
        if job.title.is_empty() {
            job.title = job.id.clone();
        }
    }
    jobs
}

// ── CUPS job progress over IPP ───────────────────────────────────────────────
//
// `lpstat` and `lpq` print no page counts at all. CUPS keeps them on the job —
// `job-impressions-completed` advances as the filter chain passes each page on —
// and answers for them only over IPP. So one `Get-Jobs` request goes to the same
// server `lpstat` talks to, and everything it adds is optional: a failed read (a
// remote server, encryption required, an old CUPS) leaves those fields `None`
// and the rest of the snapshot as it was.
//
// It is HTTP spoken by hand: IPP's wire format is a flat run of tag–length–value
// records, and three integers do not justify a client dependency.

/// Where the CUPS client library would connect.
#[cfg_attr(target_os = "windows", allow(dead_code))]
#[derive(Debug, Clone, PartialEq)]
pub enum CupsServer {
    Socket(std::path::PathBuf),
    /// `host:port`, plus the bare host for the `Host` header.
    Tcp { addr: String, host: String },
}

/// The page counters one IPP job record carries.
#[cfg_attr(target_os = "windows", allow(dead_code))]
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct JobProgress {
    pub pages_done: Option<u32>,
    pub pages_total: Option<u32>,
    pub printing_secs: Option<u64>,
}

/// The attributes asked for. `job-printer-up-time` is the server's "now", on the
/// same clock as `time-at-processing`.
#[cfg_attr(target_os = "windows", allow(dead_code))]
const IPP_JOB_ATTRS: [&str; 6] = [
    "job-id",
    "job-impressions",
    "job-impressions-completed",
    "job-media-sheets-completed",
    "time-at-processing",
    "job-printer-up-time",
];

/// Connect + whole exchange. Shorter than [`RUN_TIMEOUT`]: this rides on a
/// snapshot that has already spent its time on `lpstat`, and it is only extra.
#[cfg_attr(target_os = "windows", allow(dead_code))]
const IPP_TIMEOUT: Duration = Duration::from_secs(2);
#[cfg_attr(target_os = "windows", allow(dead_code))]
const IPP_MAX_RESPONSE: usize = 4 << 20;

/// The `ServerName` a `client.conf` names, if any.
#[cfg_attr(target_os = "windows", allow(dead_code))]
pub fn client_conf_server_name(text: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let mut it = line.split_whitespace();
        match (it.next(), it.next()) {
            (Some(key), Some(value)) if key.eq_ignore_ascii_case("ServerName") => {
                Some(value.to_string())
            }
            _ => None,
        }
    })
}

/// A `CUPS_SERVER` / `ServerName` value: a socket path or `host[:port]`, either
/// possibly suffixed with `/version=1.1`.
#[cfg_attr(target_os = "windows", allow(dead_code))]
pub fn parse_cups_server(value: &str) -> Option<CupsServer> {
    let value = value.trim();
    let value = match value.find("/version=") {
        Some(i) if i > 0 => &value[..i],
        _ => value,
    };
    if value.is_empty() {
        return None;
    }
    if value.starts_with('/') {
        return Some(CupsServer::Socket(value.into()));
    }
    let (host, port) = if let Some(rest) = value.strip_prefix('[') {
        let (inner, tail) = rest.split_once(']')?;
        (format!("[{inner}]"), tail.strip_prefix(':').unwrap_or("631"))
    } else {
        match value.rsplit_once(':') {
            Some((h, p)) if !h.contains(':') => (h.to_string(), p),
            Some(_) => return None, // an unbracketed IPv6 address
            None => (value.to_string(), "631"),
        }
    };
    let port: u16 = port.parse().ok()?;
    Some(CupsServer::Tcp {
        addr: format!("{host}:{port}"),
        host,
    })
}

/// Whether reaching `server` costs nothing that can hang: the socket, or a
/// loopback address. A named remote host is skipped rather than resolved —
/// name resolution has no timeout to give it, and a print server behind a dead
/// VPN would stall every poll on it for the sake of a page count.
#[cfg_attr(target_os = "windows", allow(dead_code))]
pub fn cups_server_is_local(server: &CupsServer) -> bool {
    match server {
        CupsServer::Socket(_) => true,
        CupsServer::Tcp { host, .. } => {
            host.eq_ignore_ascii_case("localhost")
                || host
                    .trim_start_matches('[')
                    .trim_end_matches(']')
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        }
    }
}

/// An IPP/2.0 `Get-Jobs` request for the not-completed jobs of every queue.
#[cfg_attr(target_os = "windows", allow(dead_code))]
pub fn ipp_get_jobs_request(user: &str) -> Vec<u8> {
    fn attr(buf: &mut Vec<u8>, tag: u8, name: &str, value: &[u8]) {
        buf.push(tag);
        buf.extend((name.len() as u16).to_be_bytes());
        buf.extend(name.as_bytes());
        buf.extend((value.len() as u16).to_be_bytes());
        buf.extend(value);
    }
    // version 2.0, operation Get-Jobs (0x000A), request-id 1, operation group.
    let mut buf = vec![0x02, 0x00, 0x00, 0x0A, 0, 0, 0, 1, 0x01];
    attr(&mut buf, 0x47, "attributes-charset", b"utf-8");
    attr(&mut buf, 0x48, "attributes-natural-language", b"en");
    attr(&mut buf, 0x45, "printer-uri", b"ipp://localhost/");
    attr(&mut buf, 0x42, "requesting-user-name", user.as_bytes());
    for (i, name) in IPP_JOB_ATTRS.iter().enumerate() {
        // Additional values of a 1setOf carry an empty name.
        let key = if i == 0 { "requested-attributes" } else { "" };
        attr(&mut buf, 0x44, key, name.as_bytes());
    }
    buf.push(0x03);
    buf
}

/// The IPP body of a raw HTTP response: `None` unless the status is 200, with a
/// chunked body put back together.
#[cfg_attr(target_os = "windows", allow(dead_code))]
pub fn http_ipp_body(raw: &[u8]) -> Option<Vec<u8>> {
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = std::str::from_utf8(&raw[..split]).ok()?;
    let body = &raw[split + 4..];
    let mut lines = head.split("\r\n");
    if lines.next()?.split_whitespace().nth(1) != Some("200") {
        return None;
    }
    let chunked = lines.any(|line| {
        let line = line.to_ascii_lowercase();
        line.starts_with("transfer-encoding:") && line.contains("chunked")
    });
    if !chunked {
        return Some(body.to_vec());
    }
    let mut out = Vec::new();
    let mut rest = body;
    loop {
        let eol = rest.windows(2).position(|w| w == b"\r\n")?;
        let size_line = std::str::from_utf8(&rest[..eol]).ok()?;
        let size = usize::from_str_radix(size_line.split(';').next()?.trim(), 16).ok()?;
        rest = &rest[eol + 2..];
        if size == 0 {
            return Some(out);
        }
        out.extend_from_slice(rest.get(..size)?);
        rest = rest.get(size + 2..)?;
    }
}

#[cfg_attr(target_os = "windows", allow(dead_code))]
#[derive(Default)]
struct RawIppJob {
    id: Option<u32>,
    total: Option<i32>,
    impressions: Option<i32>,
    sheets: Option<i32>,
    processing: Option<i32>,
    up: Option<i32>,
}

#[cfg_attr(target_os = "windows", allow(dead_code))]
fn finish_ipp_job(raw: RawIppJob, out: &mut HashMap<u32, JobProgress>) {
    let Some(id) = raw.id else { return };
    let count = |v: Option<i32>| v.and_then(|n| u32::try_from(n).ok());
    out.insert(
        id,
        JobProgress {
            pages_done: count(raw.impressions.or(raw.sheets)),
            // CUPS reports 0 for "not counted yet", which is not a page count.
            pages_total: count(raw.total).filter(|&n| n > 0),
            printing_secs: match (raw.processing, raw.up) {
                (Some(start), Some(now)) if start > 0 && now >= start => {
                    Some(u64::from((now - start).unsigned_abs()))
                }
                _ => None,
            },
        },
    );
}

/// Job id → page counters, from a `Get-Jobs` response body. An error status or
/// a damaged record yields what was read before the damage and nothing
/// invented after it; an out-of-band value (`no-value` for a job not yet
/// processing) simply leaves its field unset.
#[cfg_attr(target_os = "windows", allow(dead_code))]
pub fn parse_ipp_job_progress(body: &[u8]) -> HashMap<u32, JobProgress> {
    let mut out = HashMap::new();
    // Any status from 0x0100 up is an error (client-error-*, server-error-*).
    if body.len() < 8 || u16::from_be_bytes([body[2], body[3]]) >= 0x0100 {
        return out;
    }
    let read_len = |at: usize| {
        body.get(at..at + 2)
            .map(|b| usize::from(u16::from_be_bytes([b[0], b[1]])))
    };
    let mut job: Option<RawIppJob> = None;
    let mut pos = 8;
    while pos < body.len() {
        let tag = body[pos];
        if tag <= 0x0F {
            // A group delimiter: 0x02 opens a job, 0x03 ends the message.
            pos += 1;
            if let Some(raw) = job.take() {
                finish_ipp_job(raw, &mut out);
            }
            match tag {
                0x03 => break,
                0x02 => job = Some(RawIppJob::default()),
                _ => {}
            }
            continue;
        }
        let Some(name_len) = read_len(pos + 1) else { break };
        let name_at = pos + 3;
        let Some(name) = body.get(name_at..name_at + name_len) else { break };
        let Some(value_len) = read_len(name_at + name_len) else { break };
        let value_at = name_at + name_len + 2;
        let Some(value) = body.get(value_at..value_at + value_len) else { break };
        pos = value_at + value_len;
        // integer (0x21) and enum (0x23) are the only shapes read here.
        let (Some(raw), 0x21 | 0x23, [a, b, c, d]) = (job.as_mut(), tag, value) else {
            continue;
        };
        let n = i32::from_be_bytes([*a, *b, *c, *d]);
        match name {
            b"job-id" => raw.id = u32::try_from(n).ok(),
            b"job-impressions" => raw.total = Some(n),
            b"job-impressions-completed" => raw.impressions = Some(n),
            b"job-media-sheets-completed" => raw.sheets = Some(n),
            b"time-at-processing" => raw.processing = Some(n),
            b"job-printer-up-time" => raw.up = Some(n),
            _ => {}
        }
    }
    if let Some(raw) = job.take() {
        finish_ipp_job(raw, &mut out);
    }
    out
}

/// The server the CUPS client library would pick, in its own precedence:
/// `CUPS_SERVER`, `~/.cups/client.conf`, `/etc/cups/client.conf`, then the
/// local socket, then `localhost:631`.
#[cfg(not(target_os = "windows"))]
fn cups_server() -> Option<CupsServer> {
    if let Ok(value) = std::env::var("CUPS_SERVER") {
        if !value.trim().is_empty() {
            return parse_cups_server(&value);
        }
    }
    let user_conf = std::env::var_os("HOME")
        .map(|home| std::path::Path::new(&home).join(".cups/client.conf"));
    for conf in user_conf
        .into_iter()
        .chain([std::path::PathBuf::from("/etc/cups/client.conf")])
    {
        if let Some(name) = std::fs::read_to_string(&conf)
            .ok()
            .and_then(|text| client_conf_server_name(&text))
        {
            return parse_cups_server(&name);
        }
    }
    for sock in ["/run/cups/cups.sock", "/var/run/cups/cups.sock", "/private/var/run/cupsd"] {
        if std::path::Path::new(sock).exists() {
            return Some(CupsServer::Socket(sock.into()));
        }
    }
    Some(CupsServer::Tcp {
        addr: "localhost:631".into(),
        host: "localhost".into(),
    })
}

/// Page counters for every not-completed job, keyed by CUPS job number. Empty
/// whenever they cannot be had cheaply — see [`cups_server_is_local`].
#[cfg(not(target_os = "windows"))]
fn ipp_job_progress() -> HashMap<u32, JobProgress> {
    use std::io::{Read, Write};

    fn exchange<S: Read + Write>(mut stream: S, request: &[u8]) -> Option<Vec<u8>> {
        stream.write_all(request).ok()?;
        let deadline = Instant::now() + IPP_TIMEOUT;
        let mut raw = Vec::new();
        let mut chunk = [0u8; 8192];
        loop {
            if Instant::now() >= deadline || raw.len() > IPP_MAX_RESPONSE {
                return None;
            }
            match stream.read(&mut chunk) {
                Ok(0) => return Some(raw),
                Ok(n) => raw.extend_from_slice(&chunk[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                Err(_) => return None,
            }
        }
    }

    let Some(server) = cups_server().filter(cups_server_is_local) else {
        return HashMap::new();
    };
    let user = std::env::var("USER")
        .or_else(|_| std::env::var("LOGNAME"))
        .ok()
        .filter(|u| !u.is_empty() && u.len() <= 255 && !u.contains(['\r', '\n']))
        .unwrap_or_else(|| crate::app_slug!().into());
    let body = ipp_get_jobs_request(&user);
    let host = match &server {
        CupsServer::Socket(_) => "localhost",
        CupsServer::Tcp { host, .. } => host.as_str(),
    };
    let mut request = format!(
        "POST / HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/ipp\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    request.extend_from_slice(&body);

    let raw = match &server {
        CupsServer::Socket(path) => std::os::unix::net::UnixStream::connect(path)
            .ok()
            .and_then(|stream| {
                stream.set_read_timeout(Some(IPP_TIMEOUT)).ok()?;
                stream.set_write_timeout(Some(IPP_TIMEOUT)).ok()?;
                exchange(stream, &request)
            }),
        CupsServer::Tcp { addr, .. } => {
            use std::net::ToSocketAddrs;
            addr.to_socket_addrs()
                .ok()
                .and_then(|mut addrs| addrs.next())
                .and_then(|sa| std::net::TcpStream::connect_timeout(&sa, IPP_TIMEOUT).ok())
                .and_then(|stream| {
                    stream.set_read_timeout(Some(IPP_TIMEOUT)).ok()?;
                    stream.set_write_timeout(Some(IPP_TIMEOUT)).ok()?;
                    exchange(stream, &request)
                })
        }
    };
    raw.and_then(|raw| http_ipp_body(&raw))
        .map(|body| parse_ipp_job_progress(&body))
        .unwrap_or_default()
}

// ── CUPS backend ─────────────────────────────────────────────────────────────

#[cfg(not(target_os = "windows"))]
fn snapshot_impl() -> PrintSnapshot {
    if !crate::paths::binary_on_path("lpstat") {
        return PrintSnapshot {
            supported: false,
            backend: "none".into(),
            note: "no CUPS tooling found on this machine (lpstat is not on PATH)".into(),
            ..Default::default()
        };
    }

    let mut note = String::new();
    let mut printers = match run_capped("lpstat", &["-l", "-p"]) {
        // `lpstat -p` exits non-zero when there are simply no printers, so the
        // exit status is deliberately not consulted — the output is.
        Ok((_, out, err)) => {
            if out.trim().is_empty() && !err.trim().is_empty() {
                note = err.trim().to_string();
            }
            parse_lpstat_printers(&out)
        }
        Err(e) => {
            return PrintSnapshot {
                supported: true,
                backend: "cups".into(),
                note: e,
                ..Default::default()
            }
        }
    };

    let default_printer = run_capped("lpstat", &["-d"])
        .ok()
        .and_then(|(_, out, _)| parse_lpstat_default(&out));
    if let Some(name) = default_printer.as_deref() {
        for p in &mut printers {
            p.is_default = p.name == name;
        }
    }

    if let Ok((_, out, _)) = run_capped("lpstat", &["-a"]) {
        let accepting = parse_lpstat_accepting(&out);
        for p in &mut printers {
            if let Some(&ok) = accepting.get(&p.name) {
                p.accepting = ok;
            }
        }
    }

    let mut jobs = match run_capped("lpstat", &["-o"]) {
        Ok((_, out, _)) => {
            let titles = run_capped("lpq", &["-a"])
                .map(|(_, lpq, _)| parse_lpq_titles(&lpq))
                .unwrap_or_default();
            merge_cups_jobs(parse_lpstat_jobs(&out), &titles)
        }
        Err(e) => {
            note = e;
            Vec::new()
        }
    };

    // Page counts are one extra read, only worth making with something queued.
    if !jobs.is_empty() {
        let progress = ipp_job_progress();
        for job in &mut jobs {
            if let Some(p) = progress.get(&job.number) {
                job.pages_done = p.pages_done;
                job.pages_total = p.pages_total;
                job.printing_secs = p.printing_secs;
            }
        }
    }

    PrintSnapshot {
        supported: true,
        backend: "cups".into(),
        default_printer,
        printers,
        jobs,
        note,
    }
}

#[cfg(not(target_os = "windows"))]
fn cancel_job_impl(_printer: &str, job_id: &str) -> Result<(), String> {
    check_job_id(job_id)?;
    let (ok, out, err) = run_capped("cancel", &[job_id])?;
    action_error("cancel", ok, out, err)
}

#[cfg(not(target_os = "windows"))]
fn cancel_all_impl(printer: &str) -> Result<(), String> {
    check_printer_name(printer)?;
    let (ok, out, err) = run_capped("cancel", &["-a", printer])?;
    action_error("cancel", ok, out, err)
}

#[cfg(not(target_os = "windows"))]
fn set_default_impl(printer: &str) -> Result<(), String> {
    check_printer_name(printer)?;
    // `lpoptions -d` sets the *user's* default (~/.cups/lpoptions), which needs
    // no admin rights — deliberately not `lpadmin -d`, which sets it for the
    // whole machine and would ask for a password Tabtivity has no business asking.
    let (ok, out, err) = run_capped("lpoptions", &["-d", printer])?;
    action_error("lpoptions", ok, out, err)
}

#[cfg(not(target_os = "windows"))]
fn set_enabled_impl(printer: &str, enabled: bool) -> Result<(), String> {
    check_printer_name(printer)?;
    let bin = if enabled { "cupsenable" } else { "cupsdisable" };
    let (ok, out, err) = run_capped(bin, &[printer])?;
    action_error(bin, ok, out, err)
}

#[cfg(not(target_os = "windows"))]
fn print_file_impl(printer: &str, path: &str, title: &str) -> Result<(), String> {
    check_printer_name(printer)?;
    let (ok, out, err) = run_capped("lp", &["-d", printer, "-t", title, path])?;
    action_error("lp", ok, out, err)
}

// ── Windows backend ──────────────────────────────────────────────────────────

/// Run a PowerShell script and hand back stdout. `-NoProfile` so a user profile
/// can neither slow the probe down nor print into the JSON we are about to
/// parse.
#[cfg(target_os = "windows")]
fn run_powershell(script: &str) -> Result<(bool, String, String), String> {
    run_capped(
        "powershell",
        &[
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            script,
        ],
    )
}

/// `Get-Printer`'s `PrinterStatus` / `Get-PrintJob`'s `JobStatus` are flag
/// enums serialized as text; map the ones that mean something to the same closed
/// set the CUPS side produces, and let everything else be `unknown`.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn windows_printer_state(status: &str) -> &'static str {
    let s = status.to_ascii_lowercase();
    if s.contains("error") || s.contains("offline") || s.contains("paused") {
        "stopped"
    } else if s.contains("printing") || s.contains("processing") {
        "printing"
    } else if s.contains("normal") || s.contains("idle") {
        "idle"
    } else {
        "unknown"
    }
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn windows_job_state(status: &str) -> &'static str {
    let s = status.to_ascii_lowercase();
    if s.contains("paused") {
        "held"
    } else if s.contains("printing") || s.contains("spooling") {
        "printing"
    } else if s.is_empty() {
        "unknown"
    } else {
        "pending"
    }
}

/// PowerShell's `ConvertTo-Json` collapses a one-element array into a bare
/// object, so every list is read through this rather than as an array.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn json_rows(value: Option<&serde_json::Value>) -> Vec<serde_json::Value> {
    match value {
        Some(serde_json::Value::Array(items)) => items.clone(),
        Some(serde_json::Value::Object(_)) => vec![value.cloned().unwrap_or_default()],
        _ => Vec::new(),
    }
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn json_str(row: &serde_json::Value, key: &str) -> String {
    row.get(key)
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .trim()
        .to_string()
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn json_u32(row: &serde_json::Value, key: &str) -> Option<u32> {
    row.get(key)
        .and_then(|v| v.as_u64())
        .and_then(|n| u32::try_from(n).ok())
}

/// Parse the one JSON document the Windows probe returns. Kept separate from
/// the spawn so it is testable on any OS — Windows is CI-verified only here, so
/// the shape must at least be pinned by a test that runs everywhere.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn parse_windows_snapshot(json: &str) -> Result<PrintSnapshot, String> {
    let root: serde_json::Value =
        serde_json::from_str(json.trim()).map_err(|e| format!("print system: {e}"))?;
    let default_printer = root
        .get("default")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let printers = json_rows(root.get("printers"))
        .iter()
        .map(|row| {
            let name = json_str(row, "Name");
            PrinterInfo {
                is_default: default_printer.as_deref() == Some(name.as_str()),
                state: windows_printer_state(&json_str(row, "PrinterStatus")).to_string(),
                description: json_str(row, "Comment"),
                location: json_str(row, "Location"),
                state_message: String::new(),
                // Windows has no "not accepting" queue state of its own; a
                // paused printer is reported through PrinterStatus above.
                accepting: true,
                name,
            }
        })
        .filter(|p| !p.name.is_empty())
        .collect();

    let jobs = json_rows(root.get("jobs"))
        .iter()
        .map(|row| {
            let number = row.get("Id").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let title = json_str(row, "DocumentName");
            PrintJob {
                id: number.to_string(),
                number,
                printer: json_str(row, "PrinterName"),
                user: json_str(row, "UserName"),
                size_bytes: row.get("Size").and_then(|v| v.as_u64()).unwrap_or(0),
                submitted: json_str(row, "SubmittedTime"),
                state: windows_job_state(&json_str(row, "JobStatus")).to_string(),
                pages_done: json_u32(row, "PagesPrinted"),
                // The spooler reports 0 for a page count it does not know yet.
                pages_total: json_u32(row, "TotalPages").filter(|&n| n > 0),
                printing_secs: None,
                title: if title.is_empty() {
                    number.to_string()
                } else {
                    title
                },
            }
        })
        .collect();

    Ok(PrintSnapshot {
        supported: true,
        backend: "windows".into(),
        default_printer,
        printers,
        jobs,
        note: String::new(),
    })
}

#[cfg(target_os = "windows")]
const WINDOWS_SNAPSHOT_SCRIPT: &str = "\
$ErrorActionPreference='SilentlyContinue';\
$p=@(Get-Printer | Select-Object Name,Comment,Location,PrinterStatus);\
$j=@(Get-Printer | Get-PrintJob | Select-Object Id,PrinterName,UserName,DocumentName,JobStatus,Size,SubmittedTime,PagesPrinted,TotalPages);\
$d=(Get-CimInstance Win32_Printer -Filter 'Default=True' | Select-Object -First 1).Name;\
[pscustomobject]@{printers=$p;jobs=$j;default=$d} | ConvertTo-Json -Depth 4 -Compress";

#[cfg(target_os = "windows")]
fn snapshot_impl() -> PrintSnapshot {
    match run_powershell(WINDOWS_SNAPSHOT_SCRIPT) {
        Ok((_, out, err)) if !out.trim().is_empty() => match parse_windows_snapshot(&out) {
            Ok(snap) => snap,
            Err(e) => PrintSnapshot {
                supported: true,
                backend: "windows".into(),
                note: if err.trim().is_empty() {
                    e
                } else {
                    err.trim().into()
                },
                ..Default::default()
            },
        },
        Ok((_, _, err)) => PrintSnapshot {
            supported: false,
            backend: "none".into(),
            note: if err.trim().is_empty() {
                "the Windows print spooler reported nothing".into()
            } else {
                err.trim().to_string()
            },
            ..Default::default()
        },
        Err(e) => PrintSnapshot {
            supported: false,
            backend: "none".into(),
            note: e,
            ..Default::default()
        },
    }
}

#[cfg(target_os = "windows")]
fn cancel_job_impl(printer: &str, job_id: &str) -> Result<(), String> {
    check_printer_name(printer)?;
    check_job_id(job_id)?;
    let script = format!(
        "Remove-PrintJob -PrinterName {} -ID {}",
        crate::quote::powershell(printer),
        crate::quote::powershell(job_id)
    );
    let (ok, out, err) = run_powershell(&script)?;
    action_error("Remove-PrintJob", ok, out, err)
}

#[cfg(target_os = "windows")]
fn cancel_all_impl(printer: &str) -> Result<(), String> {
    check_printer_name(printer)?;
    let script = format!(
        "Get-PrintJob -PrinterName {0} | Remove-PrintJob",
        crate::quote::powershell(printer)
    );
    let (ok, out, err) = run_powershell(&script)?;
    action_error("Remove-PrintJob", ok, out, err)
}

#[cfg(target_os = "windows")]
fn set_default_impl(printer: &str) -> Result<(), String> {
    check_printer_name(printer)?;
    let script = format!(
        "$p=Get-CimInstance Win32_Printer -Filter (\"Name='\" + {0}.Replace(\"'\",\"''\") + \"'\"); \
         Invoke-CimMethod -InputObject $p -MethodName SetDefaultPrinter",
        crate::quote::powershell(printer)
    );
    let (ok, out, err) = run_powershell(&script)?;
    action_error("SetDefaultPrinter", ok, out, err)
}

#[cfg(target_os = "windows")]
fn set_enabled_impl(printer: &str, enabled: bool) -> Result<(), String> {
    check_printer_name(printer)?;
    let method = if enabled { "Resume" } else { "Pause" };
    let script = format!(
        "$p=Get-CimInstance Win32_Printer -Filter (\"Name='\" + {0}.Replace(\"'\",\"''\") + \"'\"); \
         Invoke-CimMethod -InputObject $p -MethodName {1}",
        crate::quote::powershell(printer),
        method
    );
    let (ok, out, err) = run_powershell(&script)?;
    action_error(method, ok, out, err)
}

#[cfg(target_os = "windows")]
fn print_file_impl(printer: &str, path: &str, _title: &str) -> Result<(), String> {
    check_printer_name(printer)?;
    let script = format!(
        "Get-Content -LiteralPath {0} | Out-Printer -Name {1}",
        crate::quote::powershell(path),
        crate::quote::powershell(printer)
    );
    let (ok, out, err) = run_powershell(&script)?;
    action_error("Out-Printer", ok, out, err)
}

// ── Tauri surface ────────────────────────────────────────────────────────────

/// One reading of the machine's print system. Async + `spawn_blocking`: every
/// probe below shells out, and a synchronous command would run the whole thing
/// on the main thread — which is how a printer behind a dead VPN freezes the
/// window rather than showing a message in a pane.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn print_system_snapshot() -> PrintSnapshot {
    app_core::rt::spawn_blocking(snapshot_impl)
        .await
        .unwrap_or_else(|e| PrintSnapshot {
            supported: false,
            backend: "none".into(),
            note: format!("the print system probe did not finish: {e}"),
            ..Default::default()
        })
}

/// Cancel one job. `printer` is only read by the Windows backend (its API needs
/// the queue as well as the id); CUPS cancels by id alone.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn print_job_cancel(printer: String, job_id: String) -> Result<(), String> {
    app_core::rt::try_blocking("print", move || cancel_job_impl(&printer, &job_id)).await
}

/// Cancel everything queued on one printer.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn print_jobs_cancel_all(printer: String) -> Result<(), String> {
    app_core::rt::try_blocking("print", move || cancel_all_impl(&printer)).await
}

/// Make `printer` the default. On CUPS this is the *user's* default and needs no
/// elevation; on Windows it is the per-user default too.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn print_set_default(printer: String) -> Result<(), String> {
    app_core::rt::try_blocking("print", move || set_default_impl(&printer)).await
}

/// Resume (`true`) or pause (`false`) a printer's queue. This is the one action
/// here that commonly needs rights the user may not have — CUPS answers
/// "Forbidden" for a user outside `lpadmin` — so the error text is passed
/// through verbatim for the pane to show.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn print_set_enabled(printer: String, enabled: bool) -> Result<(), String> {
    app_core::rt::try_blocking("print", move || set_enabled_impl(&printer, enabled)).await
}

/// Send a small text page to `printer`, so "is this thing actually connected?"
/// has an answer that does not involve finding a document first.
///
/// The page is written by Tabtivity into the OS temp dir rather than taken from a
/// path the frontend supplies: the print manager deliberately has no
/// print-this-file command at all, so no caller can turn it into one.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn print_test_page(printer: String) -> Result<(), String> {
    app_core::rt::try_blocking("print", move || {
        check_printer_name(&printer)?;
        let body = format!(
            "{app} print test\n\n\
             Printer: {printer}\n\
             If you are reading this on paper, the queue works.\n", app = crate::brand::DISPLAY
        );
        let path = std::env::temp_dir().join(concat!(crate::app_slug!(), "-print-test.txt"));
        std::fs::write(&path, body).map_err(|e| format!("test page: {e}"))?;
        let path_str = path.to_string_lossy().into_owned();
        print_file_impl(&printer, &path_str, concat!(crate::app_name!(), " print test"))
    })
    .await
}

#[cfg(test)]
mod tests;
