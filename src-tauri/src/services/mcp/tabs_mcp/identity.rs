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

impl Class {
    /// How a class is written in the mailbox file: `cloud`, `local` or
    /// `locked:<project>`.
    pub fn to_stored(&self) -> String {
        match self {
            Class::Cloud => "cloud".into(),
            Class::Local => "local".into(),
            Class::Locked(project) => format!("locked:{project}"),
        }
    }

    /// The class a file's text names; `None` for anything else.
    pub fn from_stored(text: &str) -> Option<Class> {
        match text {
            "cloud" => Some(Class::Cloud),
            "local" => Some(Class::Local),
            _ => text.strip_prefix("locked:").filter(|p| !p.is_empty()).map(|p| Class::Locked(p.to_string())),
        }
    }
}

/// Who wrote a message, as the mailbox file keeps it: the saved tab id, the
/// class and the CLI name. A handle is not part of it: it is derived again
/// from the tab id wherever a reply needs one, and means nothing after a
/// restart.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Sender {
    pub tab: String,
    pub class: Class,
    pub cli: String,
}

impl Sender {
    pub(super) fn to_stored(&self) -> super::persist::StoredSender {
        super::persist::StoredSender { tab: self.tab.clone(), class: self.class.to_stored(), cli: self.cli.clone() }
    }
    pub(super) fn from_stored(s: &super::persist::StoredSender) -> Option<Sender> {
        Some(Sender { tab: s.tab.clone(), class: Class::from_stored(&s.class)?, cli: s.cli.clone() })
    }
    /// The seat this sender held in `state`'s `scope`, for a label lookup and
    /// a handle (its spawn nonce is not kept: nothing here reads it).
    pub(super) fn binding(&self, state: &Path, scope: &str) -> Option<Binding> {
        let handle = handle_of(state, scope, &self.tab)?;
        let seat = cockpit_mcp::Binding { state: state.into(), scope: scope.into(), id: self.tab.clone(), spawn: String::new() };
        Some(Binding { seat, class: self.class.clone(), handle, cli: self.cli.clone(), launch: Launch::default(), helper_of: None })
    }
}

/// What the grant knew about the spawn, kept for the reads that need it: the
/// launch uid (the turn hooks' and the conversation's key), the working
/// directory and the launch moment a transcript read starts from. Never in a
/// reply.
#[derive(Debug, Clone, Default)]
pub(crate) struct Launch {
    pub uid: Option<String>,
    /// The agent conversation's session id, from the saved tab.
    pub session: Option<String>,
    pub cwd: Option<String>,
    /// Milliseconds, from the saved tab (`discovery::fresh_since_of`).
    pub since: Option<i64>,
}

impl Launch {
    fn of_spawn(seat: &cockpit_mcp::Binding, opts: &crate::terminal::PtyOptions) -> Launch {
        let uid = opts.env.get(crate::app_env!("TAB_UID")).filter(|u| crate::services::agent_session::is_uuid_shaped(u)).cloned();
        let saved = crate::services::workspace::read_tab_in(&seat.path(), &seat.id, || Ok(())).ok();
        let since = saved.as_ref().and_then(crate::services::mobile_control::discovery::fresh_since_of);
        let session = saved.and_then(|tab| tab.session_id).filter(|id| !id.is_empty());
        Launch { uid, session, since, cwd: Some(opts.cwd.clone()).filter(|c| !c.is_empty()) }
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
    /// What the grant knew about the spawn (empty for a seat rebuilt from a
    /// stored sender).
    pub launch: Launch,
    /// For a helper's seat (`seat.id` is the helper id, bound at spawn from
    /// `helpers.json`): the saved tab id of the tab that asked for it. A
    /// helper and its asker are each other's only reachable tab.
    pub helper_of: Option<String>,
}

impl Binding {
    pub(super) fn sender(&self) -> Sender {
        Sender { tab: self.seat.id.clone(), class: self.class.clone(), cli: self.cli.clone() }
    }
    pub(super) fn same_seat(&self, other: &Binding) -> bool {
        self.seat.state == other.seat.state && self.seat.scope == other.seat.scope && self.seat.id == other.seat.id
    }
}

/// The binding for a spawn `grant_lanes` decided gets the lane: the cockpit
/// binding (exactly one saved agent tab for the tmux session), the class and
/// the handle. `None` (no grant) without a binding or without the handle key.
pub(crate) fn binding_for_spawn(state: &Path, opts: &crate::terminal::PtyOptions) -> Option<Binding> {
    // A helper's spawn is no saved tab: its own lookup, by the uid the host gave it.
    let Some(seat) = cockpit_mcp::binding_for_spawn(state, opts) else { return super::helper::binding_for_spawn(state, opts) };
    let handle = handle_of(&seat.state, &seat.scope, &seat.id)?;
    let launch = Launch::of_spawn(&seat, opts);
    Some(Binding { class: Class::of_spawn(opts), handle, cli: cli_name(&opts.cmd), launch, seat, helper_of: None })
}

/// The binding of a **container** tab for the tab messages lane's container
/// route: the cockpit binding of its saved agent tab
/// (`cockpit_mcp::binding_for_container_spawn`), the class and the handle.
/// Cloud class only: a container never runs a local-model tab, and a stamp, the
/// renderer's local-model flag or any mark the container path itself reads as a
/// local-model launch (`agent_api_keys::is_local_model`) is a spawn the route
/// does not serve.
#[cfg(target_os = "linux")]
pub(crate) fn binding_for_container_spawn(state: &Path, opts: &crate::terminal::PtyOptions) -> Option<Binding> {
    let class = Class::of_spawn(opts);
    if class != Class::Cloud || crate::services::agent_api_keys::is_local_model(opts) { return None; }
    let seat = cockpit_mcp::binding_for_container_spawn(state, opts)?;
    let handle = handle_of(&seat.state, &seat.scope, &seat.id)?;
    let launch = Launch::of_spawn(&seat, opts);
    Some(Binding { class, handle, cli: cli_name(&opts.cmd), launch, seat, helper_of: None })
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
/// scope, same class. (Never the same tab: [`TOOL_SEND`] answers `self`.) A
/// helper reaches its asker and nobody else, and only its asker reaches it
/// ([`helper_pair`]).
pub(crate) fn may_exchange(a: &Binding, b: &Binding) -> bool {
    a.seat.state == b.seat.state && a.seat.scope == b.seat.scope && a.class == b.class && helper_pair(a, b)
}

/// Two tabs of one scope and class where a helper is involved: only a helper
/// and the tab that asked for it. Two ordinary tabs always pass.
fn helper_pair(a: &Binding, b: &Binding) -> bool {
    match (&a.helper_of, &b.helper_of) {
        (None, None) => true,
        (Some(asker), None) => *asker == b.seat.id,
        (None, Some(asker)) => *asker == a.seat.id,
        (Some(_), Some(_)) => false,
    }
}
