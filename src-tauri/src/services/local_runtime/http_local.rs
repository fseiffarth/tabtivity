//! The bounded plaintext HTTP client every local-model runtime talks through
//! (`docs/local_runtimes_plan.md`, decision 3), factored out of
//! `services::ollama_client`.
//!
//! Two layers:
//!
//! * the transport Ollama already had — [`connect`] (bounded handshake, the
//!   `not_running` sentinel), [`connect_judged`] (the same, with the server
//!   end of the connection judged by its owner, `loopback_owner::check_connected`)
//!   and [`send_raw`] (one HTTP/1.0 request, the answer read until the server
//!   closes, up to a cap). `ollama_client` calls them and keeps its own
//!   parsing, error wording and `#[cfg(test)]` hooks;
//! * [`request`], the one the other runtimes use: the same exchange over
//!   [`connect_judged`] (with the runtime's own `listener_uid`), a
//!   response-size cap ([`MAX_RESPONSE_BYTES`]), a parsed status line (no
//!   "assume 200"), and chunked bodies decoded. Its test hook is
//!   [`test_http`], never Ollama's.
//!
//! The answer is another process's text: nothing here interprets it beyond
//! the status code and the framing.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

/// How long to wait for the TCP handshake (decision 3: 4 s). A loopback port
/// nothing listens on refuses at once; the bound is for an address on another
/// machine (`ollama_allow_remote_host`) that is off or firewalled, which would
/// otherwise block for the OS TCP timeout inside a command.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);

/// How long a status read (a model listing, a probe) waits once connected.
pub const STATUS_READ_TIMEOUT: Duration = Duration::from_secs(10);

/// The most bytes one answer to [`request`] may hold, headers included. A model
/// listing of hundreds of entries is tens of kilobytes; anything near this is
/// not an answer this client wants to hold in memory.
pub const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

/// Nothing answered: the connect failed, timed out or the name did not
/// resolve. The same sentinel Ollama's transport uses.
pub const NOT_RUNNING: &str = "not_running";

/// The error prefix of a loopback listener the owner gate refused
/// (another account's, a fenced agent's, or one nobody could identify).
pub const LISTENER_REFUSED: &str = "local_runtime_listener_refused";

/// The error prefix of an answer that is not one: too large, no status line,
/// broken framing, not UTF-8.
pub const BAD_RESPONSE: &str = "local_runtime_bad_response";

/// A runtime on a connected machine has no forward open (or this system cannot
/// forward): nothing was dialled, and nothing ever falls back to an address.
pub const TUNNEL_DOWN: &str = "local_runtime_tunnel_down";

/// A runtime on a connected machine answered its listing with 401: it wants a
/// key, or another one. An oMLX on this computer: it wants one, and none is saved.
pub const NEEDS_KEY: &str = "local_runtime_needs_key";

/// An oMLX on this computer answered 401 to the key saved for it.
pub const KEY_REJECTED: &str = "local_runtime_key_rejected";

/// What listens at an oMLX's address does not answer as one, so the key saved
/// for it was not sent.
pub const NOT_OMLX: &str = "local_runtime_not_omlx";

/// Open a connection to a resolved `host:port` within `timeout`. Every failure,
/// resolution included, is [`NOT_RUNNING`].
pub fn connect(addr: &str, timeout: Duration) -> Result<TcpStream, String> {
    use std::net::ToSocketAddrs;
    addr.to_socket_addrs()
        .ok()
        .and_then(|mut it| it.find_map(|sa| TcpStream::connect_timeout(&sa, timeout).ok()))
        .ok_or_else(|| NOT_RUNNING.to_string())
}

/// Why [`connect_judged`] handed back no stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unreached {
    /// Nothing answered on any address the name resolves to.
    NotRunning,
    /// Something answered, but the server end of every connection made was
    /// refused (the first refusal met). Nothing was written to it.
    Refused(crate::services::loopback_owner::Refusal),
}

/// [`connect`], with the server end of each connection judged before it is
/// handed back (`loopback_owner::check_connected`, gap 162): `named_uid` is
/// the uid the user named as running the server, `trusted_pids` the processes
/// this app started itself. The socket the connect reached is what is judged,
/// never the listener table, so a squatter that accepts and then closes its
/// listener is refused, and a refused address (a squatter on `[::1]` beside a
/// server on `127.0.0.1`, for a saved `localhost`) is dropped unwritten and the
/// name's next address is tried. Off Linux only the app's own port forwards
/// are refused.
pub fn connect_judged(addr: &str, timeout: Duration, named_uid: Option<u32>, trusted_pids: &[u32]) -> Result<TcpStream, Unreached> {
    use std::net::ToSocketAddrs;
    let Ok(candidates) = addr.to_socket_addrs() else { return Err(Unreached::NotRunning) };
    connect_judged_to(candidates, timeout, &crate::services::loopback_owner::Policy::current(named_uid), trusted_pids)
}

/// [`connect_judged`] over already-resolved `candidates`, in their order.
pub(crate) fn connect_judged_to(
    candidates: impl IntoIterator<Item = std::net::SocketAddr>,
    timeout: Duration,
    policy: &crate::services::loopback_owner::Policy,
    trusted_pids: &[u32],
) -> Result<TcpStream, Unreached> {
    use crate::services::loopback_owner::check_connected;
    let mut refused = None;
    for sa in candidates {
        let Ok(stream) = TcpStream::connect_timeout(&sa, timeout) else { continue };
        match check_connected(&stream, policy, trusted_pids, timeout) {
            Ok(()) => return Ok(stream),
            Err(refusal) => {
                let _ = stream.shutdown(std::net::Shutdown::Both);
                refused.get_or_insert(refusal);
            }
        }
    }
    Err(refused.map_or(Unreached::NotRunning, Unreached::Refused))
}

/// [`connect_judged`] for a runtime `target`, its failure worded as
/// [`NOT_RUNNING`] or a [`LISTENER_REFUSED`] sentence.
fn connect_target(target: &Target) -> Result<TcpStream, String> {
    connect_judged(&target.addr, CONNECT_TIMEOUT, target.listener_uid, &target.trusted_pids).map_err(|why| match why {
        Unreached::NotRunning => NOT_RUNNING.to_string(),
        Unreached::Refused(refusal) => refused_text(target, refusal),
    })
}

/// Write one HTTP/1.0 request. Bodies are always JSON. A connection to a
/// runtime on a connected machine adds its key as `Authorization: Bearer`, and
/// so does one to a runtime on this computer that has one (its per-start key,
/// gap 163, or an oMLX's saved one) ([`Wire::auth_header`]); no other
/// connection ever carries one.
fn write_request(stream: &mut impl Wire, addr: &str, method: &str, path: &str, json_body: Option<&str>) -> Result<(), String> {
    let auth = stream.auth_header();
    let req = match json_body {
        Some(body) => format!(
            "{method} {path} HTTP/1.0\r\nHost: {addr}\r\n{auth}Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        ),
        None => format!("{method} {path} HTTP/1.0\r\nHost: {addr}\r\n{auth}\r\n"),
    };
    stream.write_all(req.as_bytes()).map_err(|e| format!("write: {e}"))
}

/// Ollama's exchange: write the request, read the whole answer as text, at
/// most `cap` bytes of it. No parsing — `ollama_client` does its own.
pub(crate) fn send_raw(stream: &mut TcpStream, addr: &str, method: &str, path: &str, json_body: Option<&str>, cap: usize) -> Result<String, String> {
    let raw = send_bounded(stream, addr, method, path, json_body, cap)?;
    String::from_utf8(raw).map_err(|_| "read: stream did not contain valid UTF-8".to_string())
}

/// Write the request and read at most `cap` bytes of answer.
fn send_bounded(stream: &mut (impl Wire + Read), addr: &str, method: &str, path: &str, json_body: Option<&str>, cap: usize) -> Result<Vec<u8>, String> {
    write_request(stream, addr, method, path, json_body)?;
    let mut raw = Vec::new();
    stream.take(cap as u64 + 1).read_to_end(&mut raw).map_err(|e| format!("read: {e}"))?;
    if raw.len() > cap {
        return Err(format!("{BAD_RESPONSE}: the answer is larger than {cap} bytes"));
    }
    Ok(raw)
}

/// Who a request goes to: the dialled `host:port`, the uid the user named as
/// running the server (`listener_uid`), and the processes this app started
/// itself, whose listener passes the owner gate's namespace test. `runtime_key`:
/// the key of a runtime on this computer, sent on every request (gap 163;
/// `RuntimeRecord::local_key`).
///
/// `tunnel` is `Some` only for a runtime on a connected machine: its bytes go
/// to the forward's socket, never to `addr` (which is then only the `Host:`
/// line, the machine's own loopback address), and carry its key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub addr: String,
    pub listener_uid: Option<u32>,
    pub trusted_pids: Vec<u32>,
    pub runtime_key: Option<super::process::RuntimeKey>,
    pub tunnel: Option<Tunnel>,
}

/// Where a runtime on a connected machine is reached: the forward's local
/// socket while one is open (`None`: every request answers [`TUNNEL_DOWN`]
/// before anything is dialled), and the runtime whose key is sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tunnel {
    pub runtime_id: String,
    pub socket: Option<crate::services::port_forward::BoundSocket>,
}

/// One answer: its status code and its body (chunked framing removed).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Response {
    pub status: u16,
    pub body: String,
}

impl Response {
    pub fn is_success(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

/// One request to a runtime: bounded connect, the server end of the
/// connection judged by its owner before a byte is sent ([`connect_judged`]), `read_timeout` per read, at most [`MAX_RESPONSE_BYTES`] of answer.
/// Any status is an `Ok` — the caller judges it.
pub fn request(target: &Target, method: &str, path: &str, json_body: Option<&str>, read_timeout: Duration) -> Result<Response, String> {
    #[cfg(test)]
    if let Some(answer) = test_http::answer(&target.addr, method, path, json_body) {
        return answer;
    }
    let mut stream = dial(target)?;
    stream.set_read_timeout(Some(read_timeout)).map_err(|e| format!("set timeout: {e}"))?;
    let raw = send_bounded(&mut stream, &target.addr, method, path, json_body, MAX_RESPONSE_BYTES)?;
    parse_response(&raw)
}

/// The error of an event stream that sent nothing for the idle time: an
/// adapter turns it into its own answer, it never reaches a caller.
pub(super) const IDLE: &str = "local_runtime_idle";

/// The longest line of an event stream kept.
const MAX_LINE_BYTES: usize = 64 * 1024;

/// A `GET` answer read line by line while it is still arriving (a server-sent
/// event stream): the same judged connect and plaintext transport as
/// [`request`], but nothing is held back for the end of the answer. A line is
/// at most [`MAX_LINE_BYTES`]; a wait of more than the idle time is [`IDLE`].
pub struct Lines {
    reader: Box<dyn std::io::BufRead>,
}

impl Lines {
    /// The next line without its line end, or `None` when the stream ended.
    pub fn next_line(&mut self) -> Result<Option<String>, String> {
        use std::io::{BufRead, Read};
        let mut raw = Vec::new();
        let read = (&mut self.reader).take(MAX_LINE_BYTES as u64 + 1).read_until(b'\n', &mut raw).map_err(|e| match e.kind() {
            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut => IDLE.to_string(),
            _ => format!("read: {e}"),
        })?;
        if read == 0 {
            return Ok(None);
        }
        if raw.len() > MAX_LINE_BYTES {
            return Err(format!("{BAD_RESPONSE}: a line of the stream is longer than {MAX_LINE_BYTES} bytes"));
        }
        Ok(Some(String::from_utf8_lossy(&raw).trim_end_matches(['\r', '\n']).to_string()))
    }
}

/// Open `GET path` as a [`Lines`] stream: the status must be 2xx, chunked
/// framing is removed. The request is sent before this returns, so an event
/// the server sends after a later request is not missed.
pub fn open_lines(target: &Target, path: &str, idle: Duration) -> Result<Lines, String> {
    open_lines_with(target, "GET", path, None, idle)
}

/// [`open_lines`] for any method and an optional JSON body: a `POST` whose
/// answer streams (a chat completion with `stream: true`, the speed test's).
pub fn open_lines_with(target: &Target, method: &str, path: &str, json_body: Option<&str>, idle: Duration) -> Result<Lines, String> {
    #[cfg(test)]
    if let Some(answer) = test_http::answer(&target.addr, method, path, json_body) {
        let response = answer?;
        if !response.is_success() {
            return Err(format!("{BAD_RESPONSE}: HTTP {}", response.status));
        }
        return Ok(Lines { reader: Box::new(std::io::Cursor::new(response.body.into_bytes())) });
    }
    use std::io::BufRead;
    let mut stream = dial(target)?;
    stream.set_read_timeout(Some(idle)).map_err(|e| format!("set timeout: {e}"))?;
    write_request(&mut stream, &target.addr, method, path, json_body)?;
    let mut reader = std::io::BufReader::new(stream);
    let bad = |why: &str| format!("{BAD_RESPONSE}: {why}");
    let mut status_line = String::new();
    reader.head_line(&mut status_line).map_err(|_| bad("no status line"))?;
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .filter(|c| status_line.starts_with("HTTP/") && (100..600).contains(c))
        .ok_or_else(|| bad("no status line"))?;
    let mut chunked = false;
    for _ in 0..64 {
        let mut header = String::new();
        reader.head_line(&mut header).map_err(|_| bad("broken headers"))?;
        let header = header.trim_end();
        if header.is_empty() {
            return if (200..300).contains(&status) {
                let body: Box<dyn BufRead> = if chunked {
                    Box::new(std::io::BufReader::new(Chunked { inner: reader, left: 0, done: false }))
                } else {
                    Box::new(reader)
                };
                Ok(Lines { reader: body })
            } else {
                Err(format!("{BAD_RESPONSE}: HTTP {status}"))
            };
        }
        if let Some((name, value)) = header.split_once(':') {
            if name.trim().eq_ignore_ascii_case("transfer-encoding") && value.to_ascii_lowercase().contains("chunked") {
                chunked = true;
            }
        }
    }
    Err(bad("too many headers"))
}

/// A bounded `read_line` for the head of an answer.
trait TakeLine {
    fn head_line(&mut self, into: &mut String) -> std::io::Result<usize>;
}

impl<R: std::io::BufRead> TakeLine for R {
    fn head_line(&mut self, into: &mut String) -> std::io::Result<usize> {
        use std::io::{BufRead, Read};
        let mut raw = Vec::new();
        let n = Read::by_ref(self).take(MAX_LINE_BYTES as u64).read_until(b'\n', &mut raw)?;
        into.push_str(&String::from_utf8_lossy(&raw));
        Ok(n)
    }
}

/// A chunked body as a plain byte stream.
struct Chunked<R> {
    inner: R,
    left: usize,
    done: bool,
}

impl<R: std::io::BufRead> std::io::Read for Chunked<R> {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        use std::io::{Error, ErrorKind};
        if self.done || out.is_empty() {
            return Ok(0);
        }
        if self.left == 0 {
            let mut line = String::new();
            if self.inner.read_line(&mut line)? == 0 {
                self.done = true;
                return Ok(0);
            }
            let size = usize::from_str_radix(line.split(';').next().unwrap_or("").trim(), 16)
                .ok()
                .filter(|n| *n <= 16 * 1024 * 1024)
                .ok_or_else(|| Error::new(ErrorKind::InvalidData, "broken chunk size"))?;
            if size == 0 {
                self.done = true;
                return Ok(0);
            }
            self.left = size;
        }
        let want = out.len().min(self.left);
        let n = self.inner.read(&mut out[..want])?;
        if n == 0 {
            self.done = true;
            return Err(Error::new(ErrorKind::UnexpectedEof, "chunk cut short"));
        }
        self.left -= n;
        if self.left == 0 {
            let mut end = [0u8; 2];
            self.inner.read_exact(&mut end)?;
        }
        Ok(n)
    }
}

/// The listener owner gate for `target` (the listener table, not a
/// connection: an "is it local?" question), its refusal worded for any runtime.
/// A tunnel target has none here: the forward's socket is handed out only while
/// its forward is alive, after the owner check on the machine (`tunnel.rs`).
pub fn owner_gate(target: &Target) -> Result<(), String> {
    if target.tunnel.is_some() {
        return Ok(());
    }
    crate::services::ollama_client::owner_gate_for(&target.addr, target.listener_uid, &target.trusted_pids)
        .map_err(|refusal| refused_text(target, refusal))
}

/// A refusal of `target`'s server, worded for any runtime.
fn refused_text(target: &Target, refusal: crate::services::loopback_owner::Refusal) -> String {
    format!("{LISTENER_REFUSED}: {}", refusal.describe(&target.addr))
}

/// Split a raw answer into status and body. The status line must be there
/// (an answer without one is not HTTP); a `Transfer-Encoding: chunked` body is
/// decoded. Pure + tested.
pub fn parse_response(raw: &[u8]) -> Result<Response, String> {
    let bad = |why: &str| format!("{BAD_RESPONSE}: {why}");
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n").ok_or_else(|| bad("no header end"))?;
    let head = std::str::from_utf8(&raw[..split]).map_err(|_| bad("headers are not text"))?;
    let body = &raw[split + 4..];
    let mut lines = head.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    let mut words = status_line.split_whitespace();
    let status = match (words.next(), words.next()) {
        (Some(proto), Some(code)) if proto.starts_with("HTTP/") => code.parse::<u16>().ok().filter(|c| (100..600).contains(c)),
        _ => None,
    }
    .ok_or_else(|| bad("no status line"))?;
    let chunked = lines.any(|line| {
        line.split_once(':').is_some_and(|(name, value)| {
            name.trim().eq_ignore_ascii_case("transfer-encoding") && value.to_ascii_lowercase().contains("chunked")
        })
    });
    let body = if chunked { dechunk(body).ok_or_else(|| bad("broken chunked body"))? } else { body.to_vec() };
    let body = String::from_utf8(body).map_err(|_| bad("the body is not UTF-8"))?;
    Ok(Response { status, body })
}

/// Undo chunked framing; `None` when it is broken. Trailers are ignored.
fn dechunk(mut rest: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let line_end = rest.windows(2).position(|w| w == b"\r\n")?;
        let line = std::str::from_utf8(&rest[..line_end]).ok()?;
        let size = usize::from_str_radix(line.split(';').next()?.trim(), 16).ok()?;
        rest = &rest[line_end + 2..];
        if size == 0 {
            return Some(out);
        }
        if rest.len() < size + 2 || &rest[size..size + 2] != b"\r\n" {
            return None;
        }
        out.extend_from_slice(&rest[..size]);
        rest = &rest[size + 2..];
    }
}

// ── The dial: TCP, or a connected machine's forward ─────────────────────────

/// A stream a request is written to: what it may add to the request head.
pub(crate) trait Wire: Write {
    /// An `Authorization: Bearer …\r\n` line, or nothing. Only a
    /// [`Conn`] to a runtime with a key has one.
    fn auth_header(&self) -> String {
        String::new()
    }
}

impl Wire for TcpStream {}

/// One open connection of [`request`] or [`open_lines`]: TCP, or (Unix only)
/// the local socket of a connected machine's forward, which carries the key.
pub struct Conn {
    io: Io,
    /// The runtime whose key goes into the request head; set only by
    /// [`dial`] for a [`Tunnel`] target. The key itself is read per request
    /// and never held here.
    key_of: Option<String>,
    /// The key of a runtime on this computer (gap 163; the per-start one, or
    /// an oMLX's saved one); set only by [`dial`] for a TCP target whose
    /// [`Target::runtime_key`] is `Some`.
    started_key: Option<super::process::RuntimeKey>,
}

enum Io {
    Tcp(TcpStream),
    #[cfg(unix)]
    Unix(std::os::unix::net::UnixStream),
}

impl Conn {
    fn set_read_timeout(&self, timeout: Option<Duration>) -> std::io::Result<()> {
        match &self.io {
            Io::Tcp(s) => s.set_read_timeout(timeout),
            #[cfg(unix)]
            Io::Unix(s) => s.set_read_timeout(timeout),
        }
    }
}

impl Read for Conn {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match &mut self.io {
            Io::Tcp(s) => s.read(buf),
            #[cfg(unix)]
            Io::Unix(s) => s.read(buf),
        }
    }
}

impl Write for Conn {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match &mut self.io {
            Io::Tcp(s) => s.write(buf),
            #[cfg(unix)]
            Io::Unix(s) => s.write(buf),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        match &mut self.io {
            Io::Tcp(s) => s.flush(),
            #[cfg(unix)]
            Io::Unix(s) => s.flush(),
        }
    }
}

impl Wire for Conn {
    /// The key of a runtime on this computer (gap 163), or a connected machine's runtime's
    /// key from the keychain, read now (a blocking, bounded read: callers are
    /// `*_blocking` bodies, never async workers). No key saved: no line, and
    /// the server's 401 says [`NEEDS_KEY`].
    fn auth_header(&self) -> String {
        if let Some(key) = &self.started_key {
            return format!("Authorization: Bearer {}\r\n", key.as_str());
        }
        self.key_of
            .as_deref()
            .and_then(super::runtime_key::get)
            .map(|key| format!("Authorization: Bearer {key}\r\n"))
            .unwrap_or_default()
    }
}

/// Open the connection for `target`: TCP to `addr` within [`CONNECT_TIMEOUT`],
/// its server end judged ([`connect_target`]: [`NOT_RUNNING`] or a
/// [`LISTENER_REFUSED`] sentence), or for a [`Tunnel`] its forward's socket.
/// A tunnel with no socket, a socket that does not accept or is no longer the
/// one ssh bound (checked before and after connecting; its forward is closed),
/// and any tunnel on a system without Unix sockets are [`TUNNEL_DOWN`]:
/// nothing is sent then, and there is no fallback to `addr`.
pub fn dial(target: &Target) -> Result<Conn, String> {
    let Some(tunnel) = &target.tunnel else {
        return Ok(Conn { io: Io::Tcp(connect_target(target)?), key_of: None, started_key: target.runtime_key.clone() });
    };
    let Some(socket) = tunnel.socket.as_ref() else {
        return Err(format!("{TUNNEL_DOWN}: no forward to the machine is open"));
    };
    #[cfg(unix)]
    {
        let swapped = || {
            crate::services::port_forward::close_runtime(&tunnel.runtime_id);
            format!("{TUNNEL_DOWN}: the forward's socket was replaced, so it was closed")
        };
        if !socket.intact() {
            return Err(swapped());
        }
        let stream = std::os::unix::net::UnixStream::connect(socket.path()).map_err(|_| format!("{TUNNEL_DOWN}: the forward does not accept"))?;
        // Again, before the caller writes the request and the key.
        if !socket.intact() {
            return Err(swapped());
        }
        Ok(Conn { io: Io::Unix(stream), key_of: Some(tunnel.runtime_id.clone()), started_key: None })
    }
    #[cfg(not(unix))]
    {
        let _ = socket;
        Err(format!("{TUNNEL_DOWN}: this system cannot forward to a machine"))
    }
}

/// One `GET`-style exchange over a connection a test dialled itself (no owner
/// gate): the raw answer.
#[cfg(test)]
pub(crate) fn send_for_test(conn: &mut Conn, addr: &str, method: &str, path: &str) -> Result<Vec<u8>, String> {
    send_bounded(conn, addr, method, path, None, MAX_RESPONSE_BYTES)
}

/// A stand-in for [`request`] inside a test: while a handler is set on the
/// thread, [`request`] asks it instead of dialling, and records every request
/// with the address and body it was sent with. Unset: the transport behaves as
/// it always does. Ollama's transport has its own (`ollama_client::test_http`).
#[cfg(test)]
pub(crate) mod test_http {
    use super::Response;
    use std::cell::RefCell;
    type Handler = Box<dyn Fn(&str, &str, &str, Option<&str>) -> Result<Response, String>>;
    /// One request seen: `(addr, method, path, body)`.
    pub(crate) type Seen = (String, String, String, Option<String>);
    thread_local! {
        static HANDLER: RefCell<Option<Handler>> = const { RefCell::new(None) };
        static SEEN: RefCell<Vec<Seen>> = const { RefCell::new(Vec::new()) };
    }
    /// Answer `(addr, method, path, body)` with `handler` on this thread (`None`: stop).
    pub(crate) fn set(handler: Option<Handler>) {
        HANDLER.with(|h| *h.borrow_mut() = handler);
        SEEN.with(|s| s.borrow_mut().clear());
    }
    pub(crate) fn answer(addr: &str, method: &str, path: &str, body: Option<&str>) -> Option<Result<Response, String>> {
        HANDLER.with(|h| {
            let handler = h.borrow();
            let handler = handler.as_ref()?;
            SEEN.with(|s| s.borrow_mut().push((addr.to_owned(), method.to_owned(), path.to_owned(), body.map(str::to_owned))));
            Some(handler(addr, method, path, body))
        })
    }
    /// The requests answered so far.
    pub(crate) fn seen() -> Vec<Seen> {
        SEEN.with(|s| s.borrow().clone())
    }
    /// A `200` answer with `body`.
    pub(crate) fn ok(body: &str) -> Result<Response, String> {
        Ok(Response { status: 200, body: body.to_owned() })
    }
    /// An answer with `status` and an empty body.
    pub(crate) fn status(status: u16) -> Result<Response, String> {
        Ok(Response { status, body: String::new() })
    }
}

/// A loopback port nothing accepts on, and the socket that keeps it so: bound
/// but never listening, a connect to it is refused, and no other test or
/// program can be handed the port while the socket lives.
#[cfg(test)]
pub(super) fn closed_port() -> (tokio::net::TcpSocket, u16) {
    let socket = tokio::net::TcpSocket::new_v4().unwrap();
    socket.bind(std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, 0))).unwrap();
    let port = socket.local_addr().unwrap().port();
    (socket, port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_status_and_body() {
        let r = parse_response(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"a\":1}\r\n\r\nmore").unwrap();
        assert_eq!(r.status, 200);
        assert_eq!(r.body, "{\"a\":1}\r\n\r\nmore", "the whole body, not up to the next blank line");
        assert!(r.is_success());
        assert_eq!(parse_response(b"HTTP/1.0 404 Not Found\r\n\r\n").unwrap().status, 404);
    }

    #[test]
    fn refuses_what_is_not_an_answer() {
        for raw in [&b""[..], b"garbage", b"{\"a\":1}\r\n\r\n", b"HTTP/1.1 abc\r\n\r\n", b"HTTP/1.1 999 x\r\n\r\n", b"HTTP/1.1 200 OK\r\n"] {
            let err = parse_response(raw).unwrap_err();
            assert!(err.starts_with(BAD_RESPONSE), "{err}");
        }
        let err = parse_response(b"HTTP/1.1 200 OK\r\n\r\n\xff\xfe").unwrap_err();
        assert!(err.starts_with(BAD_RESPONSE), "{err}");
    }

    #[test]
    fn decodes_a_chunked_body() {
        let raw = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: Chunked\r\n\r\n4\r\n{\"a\"\r\n3;ext=1\r\n:1}\r\n0\r\n\r\n";
        assert_eq!(parse_response(raw).unwrap().body, "{\"a\":1}");
        let broken = b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\nff\r\nshort\r\n0\r\n\r\n";
        assert!(parse_response(broken).unwrap_err().starts_with(BAD_RESPONSE));
        // A multi-byte character split across chunks survives.
        let split = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1\r\n\u{00e9}".as_bytes();
        let mut raw = split[..split.len() - 1].to_vec();
        raw.extend_from_slice(b"\r\n1\r\n");
        raw.push(split[split.len() - 1]);
        raw.extend_from_slice(b"\r\n0\r\n\r\n");
        assert_eq!(parse_response(&raw).unwrap().body, "\u{00e9}");
    }

    /// A real exchange against a loopback listener of this process: the
    /// request is the one Ollama's transport writes, and an answer over the
    /// cap is refused.
    #[test]
    fn a_real_round_trip_is_bounded() {
        use std::io::{BufRead, BufReader};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let serve = |answer: Vec<u8>| {
            let listener = listener.try_clone().unwrap();
            std::thread::spawn(move || {
                let (mut sock, _) = listener.accept().unwrap();
                let mut first = String::new();
                BufReader::new(sock.try_clone().unwrap()).read_line(&mut first).unwrap();
                let _ = sock.write_all(&answer);
                first
            })
        };
        let server = serve(b"HTTP/1.0 200 OK\r\n\r\n{\"data\":[]}".to_vec());
        let mut stream = connect(&addr, CONNECT_TIMEOUT).unwrap();
        let raw = send_bounded(&mut stream, &addr, "GET", "/v1/models", None, 1024).unwrap();
        assert_eq!(server.join().unwrap(), "GET /v1/models HTTP/1.0\r\n");
        assert_eq!(parse_response(&raw).unwrap().body, "{\"data\":[]}");

        let mut big = b"HTTP/1.0 200 OK\r\n\r\n".to_vec();
        big.extend(std::iter::repeat_n(b'x', 2048));
        let server = serve(big);
        let mut stream = connect(&addr, CONNECT_TIMEOUT).unwrap();
        let err = send_bounded(&mut stream, &addr, "GET", "/v1/models", None, 1024).unwrap_err();
        server.join().unwrap();
        assert!(err.starts_with(BAD_RESPONSE), "{err}");
    }

    /// A real event stream: the request goes out when the stream opens, chunked
    /// framing is removed even where a chunk cuts a line, the end is `None`,
    /// and a server that goes quiet is [`IDLE`] rather than a hang.
    #[test]
    fn a_real_event_stream_is_read_line_by_line() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let target = Target { addr: listener.local_addr().unwrap().to_string(), listener_uid: None, trusted_pids: Vec::new(), runtime_key: None, tunnel: None };
        let serve = |answer: &'static [u8], hold: bool| {
            let listener = listener.try_clone().unwrap();
            std::thread::spawn(move || {
                let (mut sock, _) = listener.accept().unwrap();
                let mut first = String::new();
                std::io::BufRead::read_line(&mut std::io::BufReader::new(sock.try_clone().unwrap()), &mut first).unwrap();
                let _ = sock.write_all(answer);
                if hold {
                    std::thread::sleep(Duration::from_millis(600));
                }
                first
            })
        };
        let server = serve(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n9\r\ndata: {\"a\r\n7\r\n\":1}\n\nx\r\n0\r\n\r\n", false);
        let mut lines = open_lines(&target, "/models/sse", Duration::from_secs(5)).unwrap();
        assert_eq!(lines.next_line().unwrap().as_deref(), Some("data: {\"a\":1}"));
        assert_eq!(lines.next_line().unwrap().as_deref(), Some(""));
        assert_eq!(lines.next_line().unwrap().as_deref(), Some("x"));
        assert_eq!(lines.next_line().unwrap(), None);
        assert_eq!(server.join().unwrap(), "GET /models/sse HTTP/1.0\r\n");

        let server = serve(b"HTTP/1.0 200 OK\r\n\r\none\ntwo\n", true);
        let mut lines = open_lines(&target, "/x", Duration::from_millis(100)).unwrap();
        assert_eq!(lines.next_line().unwrap().as_deref(), Some("one"));
        assert_eq!(lines.next_line().unwrap().as_deref(), Some("two"));
        assert_eq!(lines.next_line().unwrap_err(), IDLE, "quiet for longer than the idle time");
        server.join().unwrap();

        let server = serve(b"HTTP/1.0 404 Not Found\r\n\r\nnope", false);
        assert!(open_lines(&target, "/x", Duration::from_secs(1)).err().unwrap().starts_with(BAD_RESPONSE));
        server.join().unwrap();

        let long = vec![b'x'; MAX_LINE_BYTES + 10];
        let answer: &'static [u8] = Box::leak([b"HTTP/1.0 200 OK\r\n\r\n".as_slice(), &long].concat().into_boxed_slice());
        let server = serve(answer, false);
        let mut lines = open_lines(&target, "/x", Duration::from_secs(1)).unwrap();
        assert!(lines.next_line().unwrap_err().starts_with(BAD_RESPONSE), "a line is bounded");
        server.join().unwrap();
    }

    /// A runtime this run started gets its key on every request, plain and
    /// streamed (gap 163); one without a key gets no `Authorization` at all.
    #[test]
    fn a_started_runtimes_key_rides_every_request_as_a_bearer_token() {
        use std::io::BufRead;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let serve = || {
            let listener = listener.try_clone().unwrap();
            std::thread::spawn(move || {
                let (mut sock, _) = listener.accept().unwrap();
                let mut reader = std::io::BufReader::new(sock.try_clone().unwrap());
                let mut head = Vec::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    head.push(line.trim_end().to_string());
                }
                let _ = sock.write_all(b"HTTP/1.0 200 OK\r\n\r\n{}\n");
                // End the answer, then let the client close first: under load
                // Windows can turn an immediate close into a reset.
                let _ = sock.shutdown(std::net::Shutdown::Write);
                let _ = sock.set_read_timeout(Some(Duration::from_secs(5)));
                let _ = std::io::copy(&mut reader, &mut std::io::sink());
                head
            })
        };
        let keyed = Target {
            addr: addr.clone(),
            listener_uid: None,
            trusted_pids: Vec::new(),
            runtime_key: Some(super::super::process::RuntimeKey::of("0123abcd")),
            tunnel: None,
        };
        let server = serve();
        assert_eq!(request(&keyed, "GET", "/v1/models", None, Duration::from_secs(5)).unwrap().status, 200);
        let head = server.join().unwrap();
        assert_eq!(head.iter().filter(|h| h.starts_with("Authorization:")).collect::<Vec<_>>(), ["Authorization: Bearer 0123abcd"], "{head:?}");

        let server = serve();
        let mut lines = open_lines_with(&keyed, "POST", "/v1/chat/completions", Some("{}"), Duration::from_secs(5)).unwrap();
        assert_eq!(lines.next_line().unwrap().as_deref(), Some("{}"));
        drop(lines);
        let head = server.join().unwrap();
        assert!(head.contains(&"Authorization: Bearer 0123abcd".to_string()), "{head:?}");
        assert!(head.contains(&"Content-Length: 2".to_string()), "the body framing is intact: {head:?}");

        let server = serve();
        request(&Target { runtime_key: None, ..keyed }, "GET", "/v1/models", None, Duration::from_secs(5)).unwrap();
        let head = server.join().unwrap();
        assert!(head.iter().all(|h| !h.to_ascii_lowercase().starts_with("authorization")), "{head:?}");
        assert!(!format!("{:?}", super::super::process::RuntimeKey::of("0123abcd")).contains("0123abcd"), "Debug never shows a key");
    }

    #[test]
    fn nothing_listening_is_not_running() {
        let (_held, port) = closed_port();
        assert_eq!(connect(&format!("127.0.0.1:{port}"), CONNECT_TIMEOUT).unwrap_err(), NOT_RUNNING);
        assert_eq!(connect("not an address", CONNECT_TIMEOUT).unwrap_err(), NOT_RUNNING);
    }
}
