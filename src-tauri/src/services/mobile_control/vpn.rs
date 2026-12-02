//! The desktop's OpenVPN tunnel from the phone: see each stored config's state,
//! reconnect one that is down, restart one that is up but stuck.
//!
//! The window does the work over the desktop bridge (`lib/mobileVpn.ts`), so its
//! VPN menu shows it; there is no headless answer. A tunnel reroutes the whole
//! computer, so the routes are for a phone that may open the **root console**
//! alone, and a server daemon has none. A connect that needs the computer
//! password runs in a root-console shell tab, so it also needs the phone's
//! shells. Nothing but connect and restart exists: disconnecting, importing and
//! removing a config stay desktop-only.
//!
//! A config's path never crosses: rows carry an opaque id and the file's name.

use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::{json, Value};

use super::discovery::key_id;
use super::protocol::{MobileVpnAction, MobileVpnConfig};

/// Most rows one answer carries.
const MAX_CONFIGS: usize = 32;
/// Longest config name passed on, in characters.
const MAX_NAME: usize = 80;

const STATES: [&str; 4] = ["off", "connecting", "connected", "reconnecting"];
const ENDS: [&str; 6] = ["inactive", "ping_exit", "session_timeout", "auth", "server_halt", "unknown"];

/// The phone's `{ "action": "connect" | "restart", "id", "idempotency_key" }`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VpnBody {
    pub action: MobileVpnAction,
    pub id: String,
    pub idempotency_key: String,
}

/// The opaque id a phone names a config by.
pub fn config_id(host_key: &[u8], path: &str) -> String {
    key_id(host_key, "vpn", &[path])
}

/// The stored config the phone's `id` names, from the window's own list.
pub fn find<'a>(host_key: &[u8], configs: &'a [MobileVpnConfig], id: &str) -> Option<&'a MobileVpnConfig> {
    configs.iter().find(|config| config_id(host_key, &config.path) == id)
}

fn row(host_key: &[u8], config: &MobileVpnConfig) -> Value {
    let state = if STATES.contains(&config.state.as_str()) { config.state.as_str() } else { "off" };
    let name: String = config
        .name
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '/' | '\\'))
        .take(MAX_NAME)
        .collect();
    let ended = config.ended.as_deref().filter(|end| state == "off" && ENDS.contains(end));
    json!({
        "id": config_id(host_key, &config.path),
        "name": name,
        "state": state,
        "can_restart": config.can_restart && state == "connected",
        "ended": ended,
    })
}

/// The window's `Vpn` answer as the phone gets it: the rows rebuilt, so no path
/// and no unknown field comes through. `connect` is one of `direct`,
/// `terminal`, `shells_off` (a terminal connect, and this phone's shells are
/// off) and `unavailable`.
pub fn sanitize(host_key: &[u8], connect: &str, configs: &[MobileVpnConfig], shells: bool) -> Value {
    let connect = match connect {
        "direct" => "direct",
        "terminal" if shells => "terminal",
        "terminal" => "shells_off",
        _ => "unavailable",
    };
    let rows: Vec<Value> = configs.iter().take(MAX_CONFIGS).map(|config| row(host_key, config)).collect();
    json!({ "connect": connect, "configs": rows })
}

/// The HTTP status and code for the window's refusal. Only known codes cross;
/// anything else is `desktop_error`, so no desktop text ever does.
pub fn refusal(code: &str) -> (StatusCode, &'static str) {
    match code {
        "desktop_unavailable" => (StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
        "shells_off" => (StatusCode::FORBIDDEN, "shells_off"),
        "project_ineligible" => (StatusCode::FORBIDDEN, "vpn_disabled"),
        "vpn_not_found" => (StatusCode::NOT_FOUND, "vpn_not_found"),
        "already_up" => (StatusCode::CONFLICT, "already_up"),
        "not_up" => (StatusCode::CONFLICT, "not_up"),
        "reconnecting" => (StatusCode::CONFLICT, "reconnecting"),
        "needs_login" => (StatusCode::CONFLICT, "needs_login"),
        "restart_unavailable" => (StatusCode::CONFLICT, "restart_unavailable"),
        "connect_unavailable" => (StatusCode::CONFLICT, "connect_unavailable"),
        "unknown_request" => (StatusCode::BAD_REQUEST, "unknown_request"),
        "applied_response_too_large" => (StatusCode::BAD_REQUEST, "applied_response_too_large"),
        _ => (StatusCode::BAD_GATEWAY, "desktop_error"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(path: &str, state: &str) -> MobileVpnConfig {
        MobileVpnConfig { path: path.into(), name: "work.ovpn".into(), state: state.into(), can_restart: true, ended: Some("inactive".into()) }
    }

    #[test]
    fn rows_carry_no_path_and_only_known_words() {
        let key = b"host-key";
        let mut odd = config("/home/u/state/b.ovpn", "exploded");
        odd.name = "/etc/passwd\n".into();
        odd.ended = Some("free text".into());
        let list = sanitize(key, "terminal", &[config("/home/u/state/a.ovpn", "connected"), odd], true);
        assert_eq!(list["connect"], "terminal");
        let rows = list["configs"].as_array().unwrap();
        assert_eq!(rows[0]["can_restart"], true);
        assert!(rows[0]["ended"].is_null(), "a tunnel that is up did not end");
        assert_eq!((&rows[1]["state"], &rows[1]["name"]), (&json!("off"), &json!("etcpasswd")));
        assert_eq!(rows[1]["can_restart"], false);
        assert!(rows[1]["ended"].is_null());
        assert!(!list.to_string().contains("/home/u"), "{list}");
    }

    #[test]
    fn an_id_finds_its_config_and_shells_gate_the_terminal() {
        let key = b"host-key";
        let configs = [config("/a.ovpn", "off"), config("/b.ovpn", "off")];
        let id = config_id(key, "/b.ovpn");
        assert_eq!(find(key, &configs, &id).map(|c| c.path.as_str()), Some("/b.ovpn"));
        assert!(find(b"other", &configs, &id).is_none());
        assert_eq!(sanitize(key, "terminal", &configs, false)["connect"], "shells_off");
        assert_eq!(sanitize(key, "direct", &configs, false)["connect"], "direct");
        assert_eq!(sanitize(key, "sh -c", &configs, true)["connect"], "unavailable");
    }

    #[test]
    fn only_connect_and_restart_parse() {
        let parse = |action: &str| {
            serde_json::from_value::<VpnBody>(json!({ "action": action, "id": "x", "idempotency_key": "k" })).is_ok()
        };
        assert!(parse("connect") && parse("restart"));
        assert!(!parse("disconnect") && !parse("remove"));
        assert_eq!(refusal("/home/u/secret").1, "desktop_error");
    }
}
