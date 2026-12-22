use std::{
    collections::{HashMap, VecDeque},
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use base64ct::{Base64UrlUnpadded, Encoding};
use hmac::{Hmac, Mac};
use p256::{
    ecdsa::{signature::Verifier, Signature, VerifyingKey},
    pkcs8::DecodePublicKey,
    PublicKey,
};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use subtle::ConstantTimeEq;

use super::{
    protocol::AdminDevice,
    push::{Delivery, Notice, NoticeKind, PushPrefs, PushStore},
    store,
};

type HmacSha256 = Hmac<Sha256>;
const DEVICE_SCHEMA: u32 = 1;
const PAIR_TTL: u64 = 5 * 60;
/// Separate budgets so an unauthenticated `pair` flood cannot starve a paired
/// device's `challenge`/`login`, and so one device cannot starve another.
const PAIR_ATTEMPT_BUDGET: usize = 10;
const AUTH_ATTEMPT_BUDGET: usize = 30;
/// A pairing code retires after this many wrong guesses rather than after the
/// first one: consuming it eagerly let any caller burn every code the user made.
const PAIR_CODE_ATTEMPTS: u8 = 5;
/// Backstop only. Scopes are `pair`, `auth:unknown`, and one per paired device,
/// so the live count is bounded by the device list.
const MAX_RATE_BUCKETS: usize = 64;
const CHALLENGE_TTL: u64 = 60;
/// A session slides: every authenticated request (`touch`) pushes its expiry
/// this far out again. Sessions never touch disk, so a sidecar restart still
/// invalidates every one of them — the phone re-logs in with its device key
/// when that happens. What this window closes is the gap the idle lock cannot:
/// an app the OS killed sends no `DELETE /auth/session`, and a fixed 12 h
/// token then outlived the phone's own lock by hours.
pub const SESSION_IDLE: u64 = 15 * 60;
/// The absolute cap on one login, however active the phone stays.
pub const SESSION_MAX: u64 = 12 * 60 * 60;
/// How long an open ticket (`open_ticket`) lets its one URL be fetched. Long
/// enough for the browser's PDF viewer to fetch it again or hand it to its
/// download manager, short enough that a URL left in the browser's history is
/// dead by the time anybody reads it there.
pub const OPEN_TICKET_TTL: u64 = 5 * 60;
const MAX_OPEN_TICKETS: usize = 64;

/// The phone sections a paired device can be kept out of, in the order the
/// desktop lists them. Each is a whole route family on the sidecar
/// (`host::section_guard`) and the alert rows of its kind.
pub const HIDEABLE_SECTIONS: [&str; 3] = ["todo", "calendar", "mail"];

/// A device's name, trimmed and cut to 64 characters; empty is refused.
fn clean_device_name(name: &str) -> Result<String, String> {
    let clean_name = name.trim().chars().take(64).collect::<String>();
    if clean_name.is_empty() {
        return Err("device_name_required".into());
    }
    Ok(clean_name)
}

/// A device's name (trimmed, at most 64 characters) and public key (a P-256
/// SPKI, base64url, bounded before it is parsed), or the pairing error.
fn checked_device(name: &str, public_key: &str) -> Result<String, String> {
    let clean_name = clean_device_name(name)?;
    let der = Base64UrlUnpadded::decode_vec(public_key).map_err(|_| "invalid_public_key")?;
    // Length first: the bound exists so an unauthenticated caller cannot
    // hand the SPKI parser an arbitrarily long buffer.
    if der.len() > 256 {
        return Err("invalid_public_key".into());
    }
    PublicKey::from_public_key_der(&der).map_err(|_| "invalid_public_key")?;
    Ok(clean_name)
}

pub(crate) use crate::clock::now_secs as now;

/// `N` bytes from the OS RNG — the one source for every id and key the
/// mobile host mints. A failure is an error, never a run of zeros: a zeroed id
/// collides with every other one.
pub(crate) fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).map_err(|e| format!("no system randomness: {e}"))?;
    Ok(bytes)
}

/// Unknown device ids all share one bucket, so a flood of made-up ids can never
/// evict a real device's bucket and lock the phone out.
fn auth_scope(device_id: &str, known: bool) -> String {
    if known {
        format!("auth:{device_id}")
    } else {
        "auth:unknown".into()
    }
}

fn random_id<const N: usize>() -> Result<String, String> {
    Ok(Base64UrlUnpadded::encode_string(&random_bytes::<N>()?))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub public_key: String,
    pub created_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_seen_at: Option<u64>,
    /// The device's ECDH public key for the server's device-released secrets
    /// key (hosted plan §6.8), SEC1 base64url; enrolled after pairing with a
    /// signature of the pairing key ([`AuthStore::enrol_secrets_key`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ecdh_public_key: Option<String>,
    /// [`HIDEABLE_SECTIONS`] this phone is kept out of. Plain strings, not an
    /// enum: a name a newer build wrote must not fail the whole file (and with
    /// it every phone's sign-in) here; an unknown one simply matches no route.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_sections: Vec<String>,
    /// Whether this phone may list and open shell tabs, under the host-wide
    /// `shell_tabs` switch (`discovery::shells_open`), which must be on too.
    /// A phone paired before the field has it (defaulted true): until then the
    /// host-wide switch alone decided, so it keeps what it had. A new pairing
    /// starts without ([`AuthStore::register`]).
    #[serde(default = "shells_before_the_field")]
    pub shell_tabs: bool,
}

/// [`Device::shell_tabs`] for a phone paired before the field existed.
fn shells_before_the_field() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DeviceFile {
    schema: u32,
    devices: Vec<Device>,
}

impl Default for DeviceFile {
    fn default() -> Self {
        Self {
            schema: DEVICE_SCHEMA,
            devices: vec![],
        }
    }
}

/// A server invite (hosted plan §4.1), written by the admin helper into the
/// user's control dir: the hash of a single-use pairing code.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InviteFile {
    /// [`invite_hash`] of the code.
    pub hash: String,
    pub expires_at: u64,
    #[serde(default)]
    pub attempts: u8,
}

fn device_keys_of(file: &DeviceFile) -> Vec<crate::services::server::vault::DeviceKey> {
    file.devices
        .iter()
        .filter_map(|d| d.ecdh_public_key.as_ref().map(|ecdh| crate::services::server::vault::DeviceKey { id: d.id.clone(), ecdh: ecdh.clone() }))
        .collect()
}

/// [`AuthStore::secrets_device_keys`] from the file, for a caller that does
/// not hold the store (the daemon's start, before the store opens). No file
/// is no device; an unreadable one is an error, never "no devices" — the
/// vault drops the wrap of every device a list leaves out.
pub fn read_secrets_device_keys(control_dir: &Path) -> Result<Vec<crate::services::server::vault::DeviceKey>, String> {
    let path = control_dir.join("devices.json");
    if !path.exists() {
        return Ok(Vec::new());
    }
    store::read_json::<DeviceFile>(&path).map(|f| device_keys_of(&f))
}

/// The actions that need a pairing-key signature on top of the session.
pub const SIGNED_ACTIONS: [&str; 2] = ["secrets-setup", "secrets-recovery-code"];

/// The invite file's name under the control dir.
pub const INVITE_FILE: &str = "invite.json";
/// How long an invite may be redeemed.
pub const INVITE_TTL: u64 = 24 * 60 * 60;

/// `hex(SHA-256("invite\n" ‖ code))`: what the helper writes and what
/// [`AuthStore::pair`] compares. Both sides of the server build know it.
pub fn invite_hash(code: &str) -> String {
    use sha2::Digest;
    let mut hasher = Sha256::new();
    hasher.update(b"invite\n");
    hasher.update(code.as_bytes());
    crate::digest::hex(&hasher.finalize())
}

/// Write the invite for `code` into `control_dir` (the helper's step, done
/// as the user; also what a test does to enrol a first device).
pub fn write_invite(control_dir: &Path, code: &str, expires_at: u64) -> Result<(), String> {
    store::ensure_private_dir(control_dir)?;
    store::write_json_atomic(&control_dir.join(INVITE_FILE), &InviteFile { hash: invite_hash(code), expires_at, attempts: 0 }, 0o600)
}

/// The phones paired with this host, as the desktop reads them for the
/// per-phone Mobile picker — with or without the host running, so no
/// `AuthStore` (and no `host.key`) is involved. Read exactly as
/// [`AuthStore::open`] reads the file: private, same schema. No file is no
/// phone, and nothing is written. Public keys stay behind; `online` is
/// always false here (only the running host knows sessions).
pub fn read_paired_devices(control_dir: &Path) -> Result<Vec<AdminDevice>, String> {
    let path = control_dir.join("devices.json");
    if !path.exists() {
        return Ok(vec![]);
    }
    store::ensure_private_file(&path)?;
    let file: DeviceFile = store::read_json(&path)?;
    if file.schema != DEVICE_SCHEMA {
        return Err("devices.json has an unsupported schema".into());
    }
    Ok(file
        .devices
        .into_iter()
        .map(|d| AdminDevice {
            id: d.id,
            name: d.name,
            created_at: d.created_at,
            last_seen_at: d.last_seen_at,
            online: false,
            hidden_sections: d.hidden_sections,
            shell_tabs: d.shell_tabs,
        })
        .collect())
}

/// Most phones one project's or box's per-phone list may name.
pub const MAX_SCOPE_DEVICES: usize = 64;

/// A device id as [`AuthStore::pair`] mints it: `random_id::<20>()`, 27
/// characters of unpadded base64url.
pub fn valid_device_id(id: &str) -> bool {
    id.len() == 27 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The per-phone list a scope is given (`set_*_mobile_access`): validated,
/// de-duplicated in order, and cut to the phones paired right now, so a stale
/// id is dropped in this one place. A list that names nothing — asked empty,
/// or empty once unpaired ids are gone — is refused: "only these phones" with
/// no phone is "off", and the caller says so instead.
pub fn scope_device_list(requested: &[String], paired: &[AdminDevice]) -> Result<Vec<String>, String> {
    if requested.is_empty() {
        return Err("Choose at least one phone, or turn Mobile access off".into());
    }
    if requested.len() > MAX_SCOPE_DEVICES {
        return Err(format!("At most {MAX_SCOPE_DEVICES} phones can be chosen"));
    }
    if !requested.iter().all(|id| valid_device_id(id)) {
        return Err("invalid device id".into());
    }
    let mut out: Vec<String> = Vec::new();
    for id in requested {
        if !out.contains(id) && paired.iter().any(|d| &d.id == id) {
            out.push(id.clone());
        }
    }
    if out.is_empty() {
        return Err("None of the chosen phones is paired any more".into());
    }
    Ok(out)
}

// The deadlines of everything held in memory here are `Instant`s: a wall clock
// set back (or stepped by NTP) would otherwise keep a session, a nonce or a
// ticket alive past its window. The unix `expires_at` values the phone is told
// (and a challenge's signed payload carries) are display only.
#[derive(Clone)]
struct PairCode {
    hash: [u8; 32],
    deadline: Instant,
    attempts: u8,
}

#[derive(Clone)]
struct Challenge {
    device_id: String,
    payload: String,
    deadline: Instant,
}

/// A URL the phone asked to open outside the PWA, where its `SameSite=Strict`
/// session cookie does not go along: `target` (path and query) may be fetched
/// while `session` lives and the ticket has not expired.
#[derive(Clone)]
struct OpenTicket {
    session: String,
    target: String,
    deadline: Instant,
}

#[derive(Clone)]
struct Session {
    device_id: String,
    created: Instant,
    deadline: Instant,
}

/// Where a session touched at `t` expires: the idle window from now, never
/// past the cap counted from its login.
fn session_deadline(created: Instant, t: Instant) -> Instant {
    (t + Duration::from_secs(SESSION_IDLE)).min(created + Duration::from_secs(SESSION_MAX))
}

/// `ttl` seconds from `t`.
fn after(t: Instant, ttl: u64) -> Instant {
    t + Duration::from_secs(ttl)
}

pub struct AuthStore {
    control_dir: PathBuf,
    origin: String,
    host_key: Vec<u8>,
    devices: DeviceFile,
    pairing: Option<PairCode>,
    challenges: HashMap<String, Challenge>,
    /// Single-use nonces for an action that needs the pairing key's
    /// signature on top of the session (the secrets key's set-up and a new
    /// recovery code). Apart from `challenges`, so one can never be spent
    /// as the other.
    action_challenges: HashMap<String, Challenge>,
    sessions: HashMap<String, Session>,
    tickets: HashMap<String, OpenTicket>,
    attempts: HashMap<String, VecDeque<Instant>>,
    /// Web Push subscriptions, held here so revocation drops them in the same
    /// call (`push.rs`).
    push: PushStore,
}

impl AuthStore {
    pub fn open(control_dir: &Path, origin: String) -> Result<Self, String> {
        store::ensure_private_dir(control_dir)?;
        let key_path = control_dir.join("host.key");
        let host_key = if key_path.exists() {
            store::ensure_private_file(&key_path)?;
            let key = fs::read(&key_path).map_err(|e| format!("read host key: {e}"))?;
            if key.len() != 32 {
                return Err("host.key has invalid length".into());
            }
            key
        } else {
            let key = random_bytes::<32>()?.to_vec();
            let mut options = fs::OpenOptions::new();
            options.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            use std::io::Write;
            let mut file = options
                .open(&key_path)
                .map_err(|e| format!("create host key: {e}"))?;
            file.write_all(&key)
                .and_then(|_| file.sync_all())
                .map_err(|e| e.to_string())?;
            store::ensure_private_file(&key_path)?;
            key
        };
        let devices_path = control_dir.join("devices.json");
        let devices: DeviceFile = if devices_path.exists() {
            store::ensure_private_file(&devices_path)?;
            let file: DeviceFile = store::read_json(&devices_path)?;
            if file.schema != DEVICE_SCHEMA {
                return Err("devices.json has an unsupported schema".into());
            }
            file
        } else {
            DeviceFile::default()
        };
        let push = PushStore::open(control_dir)?;
        Ok(Self {
            control_dir: control_dir.to_path_buf(),
            origin,
            host_key,
            devices,
            pairing: None,
            challenges: HashMap::new(),
            action_challenges: HashMap::new(),
            sessions: HashMap::new(),
            tickets: HashMap::new(),
            attempts: HashMap::new(),
            push,
        })
    }

    pub fn host_key(&self) -> &[u8] {
        &self.host_key
    }

    /// Expired challenges and sessions are otherwise only ever removed when the
    /// exact entry is presented again, so an abandoned login leaked one forever.
    fn sweep_expired(&mut self, t: Instant) {
        self.challenges.retain(|_, c| c.deadline >= t);
        self.action_challenges.retain(|_, c| c.deadline >= t);
        self.sessions.retain(|_, s| s.deadline >= t);
        self.tickets.retain(|_, x| x.deadline >= t);
    }

    /// Per-scope sliding window. A single global window meant 30 forged
    /// `pair` posts a minute locked the real phone out of `login` permanently,
    /// with no way back in because the same flood also ate each new code.
    fn rate_limit(&mut self, scope: &str, budget: usize) -> Result<(), String> {
        let t = Instant::now();
        self.sweep_expired(t);
        self.attempts.retain(|_, queue| {
            while queue.front().is_some_and(|v| t.saturating_duration_since(*v) > Duration::from_secs(60)) {
                queue.pop_front();
            }
            !queue.is_empty()
        });
        if !self.attempts.contains_key(scope) && self.attempts.len() >= MAX_RATE_BUCKETS {
            return Err("too_many_attempts".into());
        }
        let queue = self.attempts.entry(scope.to_string()).or_default();
        if queue.len() >= budget {
            return Err("too_many_attempts".into());
        }
        queue.push_back(t);
        Ok(())
    }

    fn keyed(&self, purpose: &[u8], value: &[u8]) -> [u8; 32] {
        let mut mac = HmacSha256::new_from_slice(&self.host_key).expect("HMAC key");
        mac.update(purpose);
        mac.update(&[0]);
        mac.update(value);
        mac.finalize().into_bytes().into()
    }

    fn save_devices(&self) -> Result<(), String> {
        store::write_json_atomic(&self.control_dir.join("devices.json"), &self.devices, 0o600)
    }

    /// Where the device list, invites and (on a server) the OIDC binding live.
    pub fn control_dir(&self) -> &Path {
        &self.control_dir
    }

    pub fn create_pairing_code(&mut self) -> Result<(String, u64), String> {
        // Rejection-sample below the largest multiple of 10^8 that fits a u32:
        // a bare modulo skews codes under 94 967 296 by ~2%.
        let raw = loop {
            let candidate = u32::from_be_bytes(random_bytes::<4>()?);
            if candidate < 4_200_000_000 {
                break candidate % 100_000_000;
            }
        };
        let code = format!("{raw:08}");
        let expires_at = now() + PAIR_TTL;
        self.pairing = Some(PairCode {
            hash: self.keyed(b"pair", code.as_bytes()),
            deadline: after(Instant::now(), PAIR_TTL),
            attempts: 0,
        });
        Ok((code, expires_at))
    }

    pub fn pair(&mut self, code: &str, name: &str, public_key: &str) -> Result<String, String> {
        self.rate_limit("pair", PAIR_ATTEMPT_BUDGET)?;
        if code.len() != 8 || !code.bytes().all(|b| b.is_ascii_digit()) {
            return Err("invalid_pairing_code".into());
        }
        let supplied = self.keyed(b"pair", code.as_bytes());
        // The code the window (or a signed-in client) minted, else — on a
        // server — the invite the admin helper left in the control dir.
        let mut invite_used = false;
        match self.pairing.as_mut() {
            Some(pairing) if pairing.deadline < Instant::now() => {
                self.pairing = None;
                return Err("invalid_pairing_code".into());
            }
            Some(pairing) if !bool::from(pairing.hash.ct_eq(&supplied)) => {
                pairing.attempts += 1;
                if pairing.attempts >= PAIR_CODE_ATTEMPTS {
                    self.pairing = None;
                }
                return Err("invalid_pairing_code".into());
            }
            Some(_) => {}
            None => {
                if !self.invite_matches(code) {
                    return Err("invalid_pairing_code".into());
                }
                invite_used = true;
            }
        }
        let clean_name = checked_device(name, public_key)?;
        // Everything is validated; only now is the code spent.
        self.pairing = None;
        if invite_used {
            let _ = fs::remove_file(self.control_dir.join(INVITE_FILE));
        }
        self.register(clean_name, public_key)
    }

    /// Pair a device whose right to pair was proven elsewhere: an identity
    /// provider's sign-in the caller verified for this account
    /// (`services::server::oidc::check`, hosted plan P5). Rate-limited like
    /// a code.
    pub fn pair_verified(&mut self, name: &str, public_key: &str) -> Result<String, String> {
        self.rate_limit("pair", PAIR_ATTEMPT_BUDGET)?;
        let clean_name = checked_device(name, public_key)?;
        self.register(clean_name, public_key)
    }

    fn register(&mut self, clean_name: String, public_key: &str) -> Result<String, String> {
        let id = random_id::<20>()?;
        self.devices.devices.push(Device {
            id: id.clone(),
            name: clean_name,
            public_key: public_key.into(),
            created_at: now(),
            last_seen_at: None,
            ecdh_public_key: None,
            hidden_sections: Vec::new(),
            shell_tabs: false,
        });
        self.save_devices()?;
        self.audit("paired", Some(&id));
        Ok(id)
    }

    /// Does `code` match a live invite in the control dir? The file is the
    /// admin helper's (hosted plan §4.1: `user add` writes it as the user,
    /// `0600`), never the gateway's — so a compromised gateway cannot enrol a
    /// device. A wrong guess counts like a pairing-code miss, and the file is
    /// removed after [`PAIR_CODE_ATTEMPTS`] of them or when it has expired.
    fn invite_matches(&mut self, code: &str) -> bool {
        let path = self.control_dir.join(INVITE_FILE);
        let Ok(mut invite) = store::read_json::<InviteFile>(&path) else { return false };
        if invite.expires_at < now() {
            let _ = fs::remove_file(&path);
            return false;
        }
        let supplied = invite_hash(code);
        if invite.hash.len() == supplied.len() && bool::from(invite.hash.as_bytes().ct_eq(supplied.as_bytes())) {
            return true;
        }
        invite.attempts += 1;
        if invite.attempts >= PAIR_CODE_ATTEMPTS {
            let _ = fs::remove_file(&path);
        } else {
            let _ = store::write_json_atomic(&path, &invite, 0o600);
        }
        false
    }

    pub fn challenge(&mut self, device_id: &str) -> Result<(String, String, u64), String> {
        let known = self.devices.devices.iter().any(|d| d.id == device_id);
        self.rate_limit(&auth_scope(device_id, known), AUTH_ATTEMPT_BUDGET)?;
        if !known {
            return Err("unknown_device".into());
        }
        let nonce = random_id::<24>()?;
        let expires_at = now() + CHALLENGE_TTL;
        let payload = format!(
            "{}\n{}\n{}\n{}\n{}",
            crate::brand::MOBILE_AUTH_CONTEXT,
            self.origin, device_id, nonce, expires_at
        );
        self.challenges.insert(
            nonce.clone(),
            Challenge {
                device_id: device_id.into(),
                payload: payload.clone(),
                deadline: after(Instant::now(), CHALLENGE_TTL),
            },
        );
        Ok((nonce, payload, expires_at))
    }

    pub fn login(
        &mut self,
        device_id: &str,
        nonce: &str,
        signature: &str,
    ) -> Result<(String, u64), String> {
        let known = self.devices.devices.iter().any(|d| d.id == device_id);
        self.rate_limit(&auth_scope(device_id, known), AUTH_ATTEMPT_BUDGET)?;
        let challenge = self.challenges.remove(nonce).ok_or("invalid_challenge")?;
        if challenge.device_id != device_id || challenge.deadline < Instant::now() {
            return Err("invalid_challenge".into());
        }
        let device = self
            .devices
            .devices
            .iter_mut()
            .find(|d| d.id == device_id)
            .ok_or("unknown_device")?;
        let der =
            Base64UrlUnpadded::decode_vec(&device.public_key).map_err(|_| "invalid_public_key")?;
        let key = PublicKey::from_public_key_der(&der).map_err(|_| "invalid_public_key")?;
        let verifying = VerifyingKey::from(key);
        let sig = Base64UrlUnpadded::decode_vec(signature).map_err(|_| "invalid_signature")?;
        if sig.len() != 64 {
            return Err("invalid_signature".into());
        }
        let sig = Signature::from_slice(&sig).map_err(|_| "invalid_signature")?;
        verifying
            .verify(challenge.payload.as_bytes(), &sig)
            .map_err(|_| "invalid_signature")?;
        device.last_seen_at = Some(now());
        let token = random_id::<32>()?;
        let created = Instant::now();
        let deadline = session_deadline(created, created);
        // What the phone is told: the same window, in its own wall-clock terms.
        let expires_at = now() + deadline.saturating_duration_since(created).as_secs();
        self.sessions.insert(
            token.clone(),
            Session {
                device_id: device_id.into(),
                created,
                deadline,
            },
        );
        self.save_devices()?;
        self.audit("login", Some(device_id));
        Ok((token, expires_at))
    }

    /// A live session for `device_id` under `token`, with no pairing round
    /// (tests elsewhere in the sidecar that need a signed-in phone). The
    /// device is listed in memory only, with its own shell switch on, so the
    /// host-wide one alone decides.
    #[cfg(all(test, windows))]
    pub(super) fn insert_test_session(&mut self, token: &str, device_id: &str) {
        if !self.devices.devices.iter().any(|d| d.id == device_id) {
            self.devices.devices.push(Device {
                id: device_id.into(),
                name: "Phone".into(),
                public_key: String::new(),
                created_at: now(),
                last_seen_at: None,
                ecdh_public_key: None,
                hidden_sections: Vec::new(),
                shell_tabs: true,
            });
        }
        let created = Instant::now();
        let deadline = session_deadline(created, created);
        self.sessions.insert(token.to_string(), Session { device_id: device_id.into(), created, deadline });
    }

    /// The device behind a live session token, without extending it. The PTY
    /// bridge's periodic re-check uses this: a tick is not the phone speaking.
    pub fn authenticate(&mut self, token: &str) -> Option<String> {
        let session = self.sessions.get(token)?.clone();
        if session.deadline < Instant::now() {
            self.sessions.remove(token);
            return None;
        }
        Some(session.device_id)
    }

    /// Whether any phone holds an unexpired session — what the host
    /// liveness refresher (`host_live`) waits for: with no phone signed in,
    /// nobody reads a remote host's tabs, so their masters are left alone.
    pub fn has_live_session(&self) -> bool {
        let t = Instant::now();
        self.sessions.values().any(|s| s.deadline >= t)
    }

    /// `authenticate`, and the session slides: every authenticated HTTP request
    /// and every frame the phone sends over its terminal socket lands here.
    pub fn touch(&mut self, token: &str) -> Option<String> {
        let t = Instant::now();
        let session = self.sessions.get_mut(token)?;
        if session.deadline < t {
            self.sessions.remove(token);
            return None;
        }
        session.deadline = session_deadline(session.created, t);
        Some(session.device_id.clone())
    }

    /// A ticket that lets `target` — one path and query — be fetched without
    /// the session cookie, for as long as the session behind `token` lives
    /// and at most `OPEN_TICKET_TTL`. The browser's own PDF viewer is a
    /// navigation handed over from the installed app, which the browser treats
    /// as arriving from outside the site: the strict cookie stays behind.
    pub fn open_ticket(&mut self, token: &str, target: &str) -> Result<String, String> {
        self.authenticate(token).ok_or("authentication_required")?;
        let t = Instant::now();
        self.sweep_expired(t);
        if self.tickets.len() >= MAX_OPEN_TICKETS {
            if let Some(oldest) = self
                .tickets
                .iter()
                .min_by_key(|(_, x)| x.deadline)
                .map(|(key, _)| key.clone())
            {
                self.tickets.remove(&oldest);
            }
        }
        let ticket = random_id::<32>()?;
        self.tickets.insert(
            ticket.clone(),
            OpenTicket {
                session: token.into(),
                target: target.into(),
                deadline: after(t, OPEN_TICKET_TTL),
            },
        );
        Ok(ticket)
    }

    /// The device behind `ticket` when it was issued for exactly `target` and
    /// neither it nor its session has ended. Using it does not slide the
    /// session: a browser tab re-reading a PDF is not the phone speaking.
    pub fn redeem_ticket(&mut self, ticket: &str, target: &str) -> Option<String> {
        let entry = self.tickets.get(ticket)?;
        if entry.deadline < Instant::now() {
            self.tickets.remove(ticket);
            return None;
        }
        if entry.target != target {
            return None;
        }
        let session = entry.session.clone();
        self.authenticate(&session)
    }

    pub fn logout(&mut self, token: &str) {
        self.sessions.remove(token);
    }

    pub fn devices(&self) -> Vec<AdminDevice> {
        let t = Instant::now();
        self.devices
            .devices
            .iter()
            .map(|d| AdminDevice {
                id: d.id.clone(),
                name: d.name.clone(),
                created_at: d.created_at,
                last_seen_at: d.last_seen_at,
                online: self.sessions.values().any(|s| s.device_id == d.id && s.deadline >= t),
                hidden_sections: d.hidden_sections.clone(),
                shell_tabs: d.shell_tabs,
            })
            .collect()
    }

    /// Register a signed-in device's ECDH key for the secrets key (§6.8).
    /// The session alone is not enough: the request carries a signature of
    /// the device's own pairing key, which a stolen cookie does not have.
    pub fn enrol_secrets_key(&mut self, device_id: &str, ecdh: &str, signature: &str) -> Result<(), String> {
        let device = self.devices.devices.iter_mut().find(|d| d.id == device_id).ok_or("unknown_device")?;
        crate::services::server::vault::Vault::check_enrolment(&self.origin, device_id, &device.public_key, ecdh, signature)?;
        // A new key for a device that had one (its browser lost the old
        // private key, or a save failed after an earlier enrolment): the wrap
        // made for the old key can never be opened again, and `wrap_missing`
        // skips a device that has a wrap — drop it, so the caller's
        // `wrap_missing` (while unlocked) or the next release wraps the new one.
        let changed = device.ecdh_public_key.as_deref().is_some_and(|old| old != ecdh);
        device.ecdh_public_key = Some(ecdh.to_string());
        if changed {
            if let Some(vault) = crate::services::server::vault::vault() {
                vault.drop_wrap(device_id);
            }
        }
        self.save_devices()?;
        self.audit("secrets_enrolled", Some(device_id));
        Ok(())
    }

    /// A nonce for `action` (user decision 2026-10-03: the secrets key's
    /// set-up and a new recovery code need the pairing key, not only the
    /// session). The device signs [`Vault::action_payload`] over it, built
    /// on its own side from these fields, never a text the server sends.
    ///
    /// [`Vault::action_payload`]: crate::services::server::vault::Vault::action_payload
    pub fn action_challenge(&mut self, device_id: &str, action: &str) -> Result<(String, u64), String> {
        if !SIGNED_ACTIONS.contains(&action) {
            return Err("unknown_action".into());
        }
        if !self.devices.devices.iter().any(|d| d.id == device_id) {
            return Err("unknown_device".into());
        }
        let t = now();
        let held = Instant::now();
        self.action_challenges.retain(|_, c| c.deadline >= held);
        if self.action_challenges.values().filter(|c| c.device_id == device_id).count() >= 4 || self.action_challenges.len() >= 256 {
            return Err("rate_limited".into());
        }
        let nonce = random_id::<24>()?;
        let expires_at = t + CHALLENGE_TTL;
        let payload = crate::services::server::vault::Vault::action_payload(&self.origin, device_id, action, &nonce, expires_at);
        self.action_challenges.insert(nonce.clone(), Challenge { device_id: device_id.into(), payload, deadline: after(held, CHALLENGE_TTL) });
        Ok((nonce, expires_at))
    }

    /// Spend an action nonce: the signature must be the device's pairing key
    /// over the payload made for this device and this action.
    pub fn verify_action(&mut self, device_id: &str, action: &str, nonce: &str, signature: &str) -> Result<(), String> {
        let challenge = self.action_challenges.remove(nonce).ok_or("invalid_challenge")?;
        if challenge.device_id != device_id || challenge.deadline < Instant::now() || !challenge.payload.contains(&format!("\n{action}\n{nonce}\n")) {
            return Err("invalid_challenge".into());
        }
        let device = self.devices.devices.iter().find(|d| d.id == device_id).ok_or("unknown_device")?;
        let der = Base64UrlUnpadded::decode_vec(&device.public_key).map_err(|_| "invalid_public_key")?;
        let verifying = VerifyingKey::from(PublicKey::from_public_key_der(&der).map_err(|_| "invalid_public_key")?);
        let sig = Base64UrlUnpadded::decode_vec(signature).map_err(|_| "invalid_signature")?;
        let sig = Signature::from_slice(&sig).map_err(|_| "invalid_signature")?;
        verifying.verify(challenge.payload.as_bytes(), &sig).map_err(|_| "invalid_signature")?;
        self.audit(action, Some(device_id));
        Ok(())
    }

    /// Every paired device's enrolled ECDH key.
    pub fn secrets_device_keys(&self) -> Vec<crate::services::server::vault::DeviceKey> {
        device_keys_of(&self.devices)
    }

    /// Whether `device_id` is kept out of `section`. An unknown device hides
    /// nothing here — it never got past `authenticate` to ask.
    pub fn hides(&self, device_id: &str, section: &str) -> bool {
        self.devices
            .devices
            .iter()
            .any(|d| d.id == device_id && d.hidden_sections.iter().any(|s| s == section))
    }

    /// The sections `device_id` is kept out of, for its own status probe.
    pub fn hidden_sections(&self, device_id: &str) -> Vec<String> {
        self.devices
            .devices
            .iter()
            .find(|d| d.id == device_id)
            .map(|d| d.hidden_sections.clone())
            .unwrap_or_default()
    }

    /// Keep one paired phone out of these sections (and only these): the
    /// desktop's per-device switches. Names outside [`HIDEABLE_SECTIONS`] are
    /// refused; the stored list is in that canonical order, without repeats.
    pub fn set_hidden_sections(&mut self, device_id: &str, sections: &[String]) -> Result<(), String> {
        if let Some(bad) = sections.iter().find(|s| !HIDEABLE_SECTIONS.contains(&s.as_str())) {
            return Err(format!("unknown section {bad:?}"));
        }
        let device = self
            .devices
            .devices
            .iter_mut()
            .find(|d| d.id == device_id)
            .ok_or("unknown device")?;
        device.hidden_sections = HIDEABLE_SECTIONS
            .iter()
            .filter(|known| sections.iter().any(|s| s == *known))
            .map(|s| (*s).to_string())
            .collect();
        self.save_devices()?;
        self.audit("sections_changed", Some(device_id));
        Ok(())
    }

    /// Whether `device_id` itself may have shell tabs ([`Device::shell_tabs`]).
    /// Only half the gate: the host-wide `discovery::shells_open` is the other.
    /// An unknown device has none.
    pub fn shells_for(&self, device_id: &str) -> bool {
        self.devices.devices.iter().any(|d| d.id == device_id && d.shell_tabs)
    }

    /// Let one paired phone have shell tabs, or not: the desktop's per-device
    /// switch. Turning it off unlists that phone's shells at once and detaches
    /// an open one at `pty_bridge`'s next re-check.
    pub fn set_shell_tabs(&mut self, device_id: &str, on: bool) -> Result<(), String> {
        let device = self
            .devices
            .devices
            .iter_mut()
            .find(|d| d.id == device_id)
            .ok_or("unknown device")?;
        device.shell_tabs = on;
        self.save_devices()?;
        self.audit(if on { "shells_on" } else { "shells_off" }, Some(device_id));
        Ok(())
    }

    /// Rename one paired phone: only the label the desktop lists it under (the
    /// pairing key and id, hence every session and access list, stay).
    pub fn rename_device(&mut self, device_id: &str, name: &str) -> Result<(), String> {
        let name = clean_device_name(name)?;
        let device = self
            .devices
            .devices
            .iter_mut()
            .find(|d| d.id == device_id)
            .ok_or("unknown device")?;
        if device.name == name {
            return Ok(());
        }
        device.name = name;
        self.save_devices()?;
        self.audit("renamed", Some(device_id));
        Ok(())
    }

    pub fn revoke(&mut self, device_id: &str) -> Result<(), String> {
        let before = self.devices.devices.len();
        self.devices.devices.retain(|d| d.id != device_id);
        if before == self.devices.devices.len() {
            return Err("unknown device".into());
        }
        self.sessions.retain(|_, s| s.device_id != device_id);
        self.challenges.retain(|_, c| c.device_id != device_id);
        self.action_challenges.retain(|_, c| c.device_id != device_id);
        // The device list is saved first: a crash before the vault below
        // leaves a wrap of a device no longer listed, which the next release
        // drops and rotates for; the other order left a device whose key had
        // been rotated away still paired on disk, to be wrapped again.
        let saved = self.save_devices();
        // §6.8: a revoked device's wrap of the secrets key goes with it, and
        // the key is rotated (now if unlocked, else at the next release), so
        // the device and an old copy of the wraps open nothing new.
        if let Some(vault) = crate::services::server::vault::vault() {
            if let Err(error) = vault.revoke(device_id, &self.secrets_device_keys()) {
                eprintln!("secrets: revoking {device_id}: {error} (the rotation is retried at the next release)");
            }
        }
        saved?;
        self.push.forget_device(device_id)?;
        self.audit("revoked", Some(device_id));
        Ok(())
    }

    pub fn forget_all(&mut self) -> Result<(), String> {
        let forgotten: Vec<String> = self.devices.devices.iter().map(|d| d.id.clone()).collect();
        self.devices.devices.clear();
        self.sessions.clear();
        self.challenges.clear();
        self.action_challenges.clear();
        self.pairing = None;
        // Saved before the vault hears of it, as in `revoke`.
        let saved = self.save_devices();
        if let Some(vault) = crate::services::server::vault::vault() {
            if let Err(error) = vault.forget_devices(&forgotten) {
                eprintln!("secrets: forgetting every device: {error} (the rotation is retried at the next release)");
            }
        }
        saved?;
        self.push.forget_all()?;
        let next = random_bytes::<32>()?;
        let key_path = self.control_dir.join("host.key");
        // Written beside and renamed over, never truncated in place: a crash
        // between the truncate and the write left a zero-byte key, on which
        // every later start failed with "host.key has invalid length" until
        // somebody found and deleted the file by hand.
        store::write_bytes_atomic(&key_path, &next, 0o600)?;
        store::ensure_private_file(&key_path)?;
        self.host_key = next.to_vec();
        self.audit("forgot_all", None);
        Ok(())
    }

    pub fn push(&self) -> &PushStore {
        &self.push
    }

    /// Store this paired device's push subscription.
    pub fn push_subscribe(
        &mut self,
        device_id: &str,
        endpoint: &str,
        p256dh: &str,
        auth: &str,
        prefs: PushPrefs,
    ) -> Result<(), String> {
        if !self.devices.devices.iter().any(|d| d.id == device_id) {
            return Err("unknown device".into());
        }
        self.push.subscribe(device_id, endpoint, p256dh, auth, prefs)?;
        self.audit("push_subscribed", Some(device_id));
        Ok(())
    }

    pub fn push_unsubscribe(&mut self, device_id: &str) -> Result<(), String> {
        self.push.forget_device(device_id)?;
        self.audit("push_unsubscribed", Some(device_id));
        Ok(())
    }

    /// The encrypted posts for one notice, to every paired device that
    /// subscribed — and, when `allowed` is a list (an agent notice for a
    /// scope open only to some phones), only to those of them. The desktop's
    /// tag carries raw desktop ids, so the phone gets a keyed digest of it —
    /// stable, so a repeat replaces rather than stacks, and meaningless off
    /// this host.
    pub fn push_deliveries(&mut self, notice: &Notice, allowed: Option<&[String]>) -> Result<Vec<Delivery>, String> {
        let tag = Base64UrlUnpadded::encode_string(&self.keyed(b"push-tag", notice.tag.as_bytes())[..12]);
        let paired: Vec<String> = self
            .devices
            .devices
            .iter()
            // A phone kept out of the Calendar gets no reminder either.
            .filter(|d| notice.kind != NoticeKind::Calendar || !d.hidden_sections.iter().any(|s| s == "calendar"))
            .map(|d| d.id.clone())
            .filter(|id| allowed.is_none_or(|allowed| allowed.contains(id)))
            .collect();
        self.push.deliveries(notice, &tag, &paired)
    }

    /// The push service said `endpoint` is gone: its row lapses, keeping the
    /// phone's choices for its next sign-in (`PushStore::lapse_endpoint`).
    pub fn push_lapse_endpoint(&mut self, endpoint: &str) {
        self.push.lapse_endpoint(endpoint);
    }

    fn audit(&self, event: &str, device_id: Option<&str>) {
        #[derive(Serialize)]
        struct Row<'a> {
            at: u64,
            event: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            device_id: Option<&'a str>,
        }
        let path = self.control_dir.join("audit.jsonl");
        if fs::metadata(&path).is_ok_and(|m| m.len() > 1024 * 1024) {
            let _ = fs::rename(&path, self.control_dir.join("audit.jsonl.1"));
        }
        let mut options = fs::OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        if let Ok(mut file) = options.open(path) {
            use std::io::Write;
            if let Ok(row) = serde_json::to_string(&Row {
                at: now(),
                event,
                device_id,
            }) {
                let _ = writeln!(file, "{row}");
            }
        }
    }
}

#[cfg(test)]
mod tests;
