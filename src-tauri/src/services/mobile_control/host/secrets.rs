//! The phone's routes on the device-released secrets key: enrol, unlock,
//! recovery and the signed-action check they share.

use super::*;

// ── The device-released secrets key (hosted plan §6.8) ──────────────────────
//
// A server daemon only (`vault::vault()`); the desktop's sidecar answers
// `available: false` and the phone does nothing more. See `server::vault`.

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SecretsEnrolBody {
    ecdh_public_key: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SecretsFinishBody {
    id: String,
    transport: String,
    nonce: String,
    sealed: String,
}

pub(super) async fn secrets_state(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    let device_id = match authenticate(&headers, &state) {
        Ok(phone) => phone.device_id().to_string(),
        Err(error) => return error,
    };
    let Some(vault) = crate::services::server::vault::vault() else {
        return (StatusCode::OK, Json(json!({ "available": false })));
    };
    let enrolled = state.auth.lock_ok().secrets_device_keys().iter().any(|k| k.id == device_id);
    let status = vault.status();
    // The identity a device compares with the one it pinned: a mismatch is
    // the cue to re-pin with the recovery code, never to trust it silently.
    let identity = if status.set_up { vault.identity_public().ok() } else { None };
    (
        StatusCode::OK,
        Json(json!({
            "available": true,
            "setUp": status.set_up,
            "unlocked": status.unlocked,
            "enrolled": enrolled,
            "recoveryCode": status.recovery_code,
            // A device was revoked since the code was made: make a new one.
            "newCodeRecommended": status.new_code_recommended,
            // The mailbox's re-key after a revoke, while one is under way.
            "mailRekey": crate::services::mail_rekey::status(&vault.mail_dir()),
            "identity": identity,
        })),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SecretsChallengeBody {
    action: String,
}

/// A nonce for a signed secrets action (set-up, a new recovery code).
pub(super) async fn secrets_challenge(State(state): State<HostState>, headers: HeaderMap, body: Bytes) -> impl IntoResponse {
    let device_id = match authenticate(&headers, &state) {
        Ok(phone) => phone.device_id().to_string(),
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    if crate::services::server::vault::vault().is_none() {
        return api_error(StatusCode::NOT_FOUND, "not_a_server");
    }
    let Ok(request) = request_body::parse_json::<SecretsChallengeBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    match state.auth.lock_ok().action_challenge(&device_id, &request.action) {
        Ok((nonce, expires_at)) => (StatusCode::OK, Json(json!({ "nonce": nonce, "expiresAt": expires_at }))),
        Err(code) if code == "rate_limited" => api_error(StatusCode::TOO_MANY_REQUESTS, &code),
        Err(code) => api_error(StatusCode::BAD_REQUEST, &code),
    }
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct SignedActionBody {
    #[serde(default)]
    nonce: Option<String>,
    #[serde(default)]
    signature: Option<String>,
}

/// The pairing key's signature over an action nonce (user decision
/// 2026-10-03): a session cookie alone is refused with `signature_required`.
fn check_signed_action(state: &HostState, device_id: &str, action: &str, body: &[u8]) -> Result<(), (StatusCode, Json<serde_json::Value>)> {
    let request = request_body::parse_json::<SignedActionBody>(body).map_err(|_| api_error(StatusCode::BAD_REQUEST, "invalid_request"))?;
    let (Some(nonce), Some(signature)) = (request.nonce, request.signature) else {
        return Err(api_error(StatusCode::FORBIDDEN, "signature_required"));
    };
    state
        .auth
        .lock_ok()
        .verify_action(device_id, action, &nonce, &signature)
        .map_err(|code| api_error(StatusCode::FORBIDDEN, &code))
}

/// What a device needs to re-pin a changed identity key with its recovery
/// code (`Vault::repin_offer`); the code itself never comes here.
pub(super) async fn secrets_repin(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    if let Err(error) = authenticate(&headers, &state) {
        return error;
    }
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Some(vault) = crate::services::server::vault::vault() else {
        return api_error(StatusCode::NOT_FOUND, "not_a_server");
    };
    match vault.repin_offer(&state.config.origin) {
        Ok(offer) => (StatusCode::OK, Json(serde_json::to_value(offer).unwrap_or_default())),
        Err(code) if code == "not_set_up" || code == "recovery_outdated" => api_error(StatusCode::CONFLICT, &code),
        Err(error) => {
            eprintln!("secrets: re-pin offer: {error}");
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "identity_unavailable")
        }
    }
}

pub(super) async fn secrets_enrol(State(state): State<HostState>, headers: HeaderMap, body: Bytes) -> impl IntoResponse {
    let device_id = match authenticate(&headers, &state) {
        Ok(phone) => phone.device_id().to_string(),
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Some(vault) = crate::services::server::vault::vault() else {
        return api_error(StatusCode::NOT_FOUND, "not_a_server");
    };
    let Ok(request) = request_body::parse_json::<SecretsEnrolBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let keys = {
        let mut auth = state.auth.lock_ok();
        if let Err(code) = auth.enrol_secrets_key(&device_id, &request.ecdh_public_key, &request.signature) {
            return api_error(StatusCode::BAD_REQUEST, &code);
        }
        auth.secrets_device_keys()
    };
    let identity = match vault.identity_public() {
        Ok(identity) => identity,
        Err(error) => {
            eprintln!("secrets: identity key: {error}");
            return api_error(StatusCode::INTERNAL_SERVER_ERROR, "identity_unavailable");
        }
    };
    // Enrolled while K is held: wrapped at once; otherwise at the next release.
    vault.wrap_missing(&keys);
    (StatusCode::OK, Json(json!({ "identity": identity })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SecretsRecoverBody {
    code: String,
}

/// Mint K and answer its recovery code — the only time it is ever shown.
/// Signed by the device's pairing key ([`check_signed_action`]).
pub(super) async fn secrets_setup(State(state): State<HostState>, headers: HeaderMap, body: Bytes) -> Response<Body> {
    let device_id = match authenticate(&headers, &state) {
        Ok(phone) => phone.device_id().to_string(),
        Err(error) => return error.into_response(),
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin").into_response();
    }
    let Some(vault) = crate::services::server::vault::vault() else {
        return api_error(StatusCode::NOT_FOUND, "not_a_server").into_response();
    };
    if let Err(error) = check_signed_action(&state, &device_id, "secrets-setup", &body) {
        return error.into_response();
    }
    let keys = state.auth.lock_ok().secrets_device_keys();
    match vault.set_up(&keys) {
        Ok(code) => {
            let mut response = Json(json!({ "code": code.as_str() })).into_response();
            response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            response
        }
        Err(error) => api_error(StatusCode::CONFLICT, &error).into_response(),
    }
}

/// A fresh recovery code while unlocked; the old one stops working. Signed
/// by the device's pairing key ([`check_signed_action`]).
pub(super) async fn secrets_new_recovery_code(State(state): State<HostState>, headers: HeaderMap, body: Bytes) -> Response<Body> {
    let device_id = match authenticate(&headers, &state) {
        Ok(phone) => phone.device_id().to_string(),
        Err(error) => return error.into_response(),
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin").into_response();
    }
    let Some(vault) = crate::services::server::vault::vault() else {
        return api_error(StatusCode::NOT_FOUND, "not_a_server").into_response();
    };
    if let Err(error) = check_signed_action(&state, &device_id, "secrets-recovery-code", &body) {
        return error.into_response();
    }
    match vault.new_recovery_code() {
        Ok(code) => {
            let mut response = Json(json!({ "code": code.as_str() })).into_response();
            response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            response
        }
        Err(error) => api_error(StatusCode::CONFLICT, &error).into_response(),
    }
}

pub(super) async fn secrets_recover(State(state): State<HostState>, headers: HeaderMap, body: Bytes) -> impl IntoResponse {
    if let Err(error) = authenticate(&headers, &state) {
        return error;
    }
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Some(vault) = crate::services::server::vault::vault() else {
        return api_error(StatusCode::NOT_FOUND, "not_a_server");
    };
    let Ok(request) = request_body::parse_json::<SecretsRecoverBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let code = zeroize::Zeroizing::new(request.code);
    let keys = state.auth.lock_ok().secrets_device_keys();
    match vault.recover(&code, &keys) {
        Ok(()) => (StatusCode::OK, Json(json!({ "state": "unlocked" }))),
        Err(_) => api_error(StatusCode::BAD_REQUEST, "invalid_recovery_code"),
    }
}

pub(super) async fn secrets_unlock_start(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    let device_id = match authenticate(&headers, &state) {
        Ok(phone) => phone.device_id().to_string(),
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Some(vault) = crate::services::server::vault::vault() else {
        return api_error(StatusCode::NOT_FOUND, "not_a_server");
    };
    match vault.start_unlock(&state.config.origin, &device_id) {
        Ok(start) => (StatusCode::OK, Json(serde_json::to_value(start).unwrap_or_default())),
        Err(code) => api_error(StatusCode::TOO_MANY_REQUESTS, &code),
    }
}

pub(super) async fn secrets_unlock_finish(State(state): State<HostState>, headers: HeaderMap, body: Bytes) -> impl IntoResponse {
    let device_id = match authenticate(&headers, &state) {
        Ok(phone) => phone.device_id().to_string(),
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Some(vault) = crate::services::server::vault::vault() else {
        return api_error(StatusCode::NOT_FOUND, "not_a_server");
    };
    let Ok(request) = request_body::parse_json::<SecretsFinishBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let keys = state.auth.lock_ok().secrets_device_keys();
    // The ECDH and the wrap are a few microseconds; the listeners (mail
    // reopening) run on their own threads.
    match vault.finish_unlock(&device_id, &request.id, &request.transport, &request.nonce, &request.sealed, &keys) {
        Ok(()) => (StatusCode::OK, Json(json!({ "state": "unlocked" }))),
        Err(code) => api_error(StatusCode::BAD_REQUEST, &code),
    }
}
