//! Who a tab is in the lane: its [`Class`], its [`Binding`] (the cockpit lane's
//! seat plus class, handle and CLI), the handles and ids, and [`may_exchange`].

use std::path::Path;
use std::sync::OnceLock;

use crate::services::cockpit_mcp;

// ── Identity ────────────────────────────────────────────────────────────────

/// Which tabs of a scope may exchange: fixed at grant, never from the
/// renderer's `local_model` flag alone or the saved tab's `kind`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Class {
    /// A cloud agent (or any spawn not given the scope's local-model home).
    Cloud,
    /// A local-model tab of an unlocked project: its spawn got the
    /// `<scope>.local` home.
    Local,
    /// A verified local launch of a Local-models-only project: the gate's
    /// stamp (`agent_privacy::STAMP_ENV`) names this project.
    Locked(String),
}

impl Class {
    /// The class of a spawn as `grant_lanes` sees it, after the gate ran:
    /// the gate's stamp first, then the home the spawn is given.
    pub fn of_spawn(opts: &crate::terminal::PtyOptions) -> Self {
        if let Some(project) = opts.env.get(crate::services::agent_privacy::STAMP_ENV) {
            return Class::Locked(project.clone());
        }
        if opts.local_model { Class::Local } else { Class::Cloud }
    }
}

/// A tab's seat in the lane: the cockpit binding (state dir, scope, saved tab
/// id), its class and the handle siblings know it by.
#[derive(Debug, Clone)]
pub(crate) struct Binding {
    pub seat: cockpit_mcp::Binding,
    pub class: Class,
    pub handle: String,
    /// The agent CLI's name (`claude`, `codex`, …), shown in `tabs_list`.
    pub cli: String,
}

impl Binding {
    pub(super) fn same_seat(&self, other: &Binding) -> bool {
        self.seat.state == other.seat.state && self.seat.scope == other.seat.scope && self.seat.id == other.seat.id
    }
}

/// The binding for a spawn `grant_lanes` decided gets the lane: the cockpit
/// binding (exactly one saved agent tab for the tmux session), the class and
/// the handle. `None` (no grant) without a binding or without the handle key.
pub(crate) fn binding_for_spawn(state: &Path, opts: &crate::terminal::PtyOptions) -> Option<Binding> {
    let seat = cockpit_mcp::binding_for_spawn(state, opts)?;
    let handle = handle_of(&seat.state, &seat.scope, &seat.id)?;
    Some(Binding { class: Class::of_spawn(opts), handle, cli: cli_name(&opts.cmd), seat })
}

/// The CLI's file stem when it is a plain short name, else `agent`.
pub(super) fn cli_name(cmd: &str) -> String {
    let stem = Path::new(cmd).file_stem().map(|s| s.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let plain = !stem.is_empty() && stem.len() <= 32 && stem.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if plain { stem } else { "agent".into() }
}

/// The process's handle key: 32 random bytes, minted once. `None` when the OS
/// has no entropy to give — then nothing is granted (as `mint_token`).
pub(super) fn handle_key() -> Option<&'static [u8; 32]> {
    static KEY: OnceLock<Option<[u8; 32]>> = OnceLock::new();
    KEY.get_or_init(|| {
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).ok().map(|_| key)
    }).as_ref()
}

/// The handle of a saved tab under this process's key.
pub(crate) fn handle_of(state: &Path, scope: &str, tab: &str) -> Option<String> {
    handle_key().map(|key| handle_with_key(key, state, scope, tab))
}

/// `t_` + 16 hex of HMAC-SHA256 over `state ‖ 0 ‖ scope ‖ 0 ‖ tab`.
pub(crate) fn handle_with_key(key: &[u8; 32], state: &Path, scope: &str, tab: &str) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(state.as_os_str().as_encoded_bytes());
    mac.update(&[0]);
    mac.update(scope.as_bytes());
    mac.update(&[0]);
    mac.update(tab.as_bytes());
    let digest = crate::digest::hex(&mac.finalize().into_bytes());
    format!("t_{}", &digest[..16])
}

pub(super) fn valid_handle(s: &str) -> bool {
    s.len() == 18 && s.starts_with("t_") && s[2..].bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub(super) fn valid_message_id(s: &str) -> bool {
    s.len() == 18 && s.starts_with("m_") && s[2..].bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub(super) fn new_message_id() -> Option<String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).ok()?;
    Some(format!("m_{}", crate::digest::hex(&bytes)))
}

/// The exchange rule, used by list, send and read: same state dir, same
/// scope, same class. (Never the same tab: [`TOOL_SEND`] answers `self`.)
pub(crate) fn may_exchange(a: &Binding, b: &Binding) -> bool {
    a.seat.state == b.seat.state && a.seat.scope == b.seat.scope && a.class == b.class
}
