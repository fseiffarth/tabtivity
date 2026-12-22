use super::*;

/// A deadline `secs` seconds in the past.
fn ago(secs: u64) -> Instant {
    Instant::now().checked_sub(Duration::from_secs(secs)).expect("a monotonic clock older than a second")
}

#[test]
fn an_invite_file_enrols_once_and_wears_out_like_a_code() {
    let dir = tempfile::tempdir().unwrap();
    let control = dir.path().join("mobile-control");
    let mut store = AuthStore::open(&control, "https://desk.example.ts.net".into()).unwrap();
    let key = p256::ecdsa::SigningKey::random(&mut rand::rngs::OsRng);
    use p256::pkcs8::EncodePublicKey;
    let public = Base64UrlUnpadded::encode_string(key.verifying_key().to_public_key_der().unwrap().as_bytes());
    assert_eq!(store.pair("12345678", "Laptop", &public), Err("invalid_pairing_code".into()), "no code, no invite");
    write_invite(&control, "12345678", now() + 60).unwrap();
    for _ in 0..PAIR_CODE_ATTEMPTS - 1 {
        assert!(store.pair("00000000", "Laptop", &public).is_err());
    }
    assert!(control.join(INVITE_FILE).exists(), "still one guess left");
    store.pair("12345678", "Laptop", &public).expect("the invite enrols");
    assert!(!control.join(INVITE_FILE).exists(), "spent");
    assert!(store.pair("12345678", "Laptop", &public).is_err());
    // Too many misses retire the file; an expired invite is gone at first use.
    // (A fresh store: the pair rate limit is per process, ten a minute.)
    let mut store = AuthStore::open(&control, "https://desk.example.ts.net".into()).unwrap();
    write_invite(&control, "22222222", now() + 60).unwrap();
    for _ in 0..PAIR_CODE_ATTEMPTS {
        assert!(store.pair("00000000", "Laptop", &public).is_err());
    }
    assert!(!control.join(INVITE_FILE).exists());
    write_invite(&control, "33333333", now() - 1).unwrap();
    assert!(store.pair("33333333", "Laptop", &public).is_err());
    assert!(!control.join(INVITE_FILE).exists());
    assert_eq!(invite_hash("x").len(), 64);
    assert_ne!(invite_hash("x"), invite_hash("y"));
}
use p256::{
    ecdsa::{signature::Signer, SigningKey},
    elliptic_curve::rand_core::OsRng,
    pkcs8::EncodePublicKey,
};

/// The daemon's start reads the device list from the file: no file is
/// no device, but an unreadable one must not read as "no devices" (the
/// vault would drop every device's wrap).
#[test]
fn an_unreadable_device_file_is_an_error_not_an_empty_list() {
    let dir = tempfile::tempdir().expect("control dir");
    assert_eq!(read_secrets_device_keys(dir.path()), Ok(Vec::new()));
    std::fs::write(dir.path().join("devices.json"), b"{ not json").expect("write");
    assert!(read_secrets_device_keys(dir.path()).is_err());
}

/// User decision 2026-10-03: setting the secrets key up and a new
/// recovery code need the pairing key's signature over a single-use
/// nonce made for that device and that action.
#[test]
fn signed_actions_need_the_pairing_key_and_are_single_use() {
    let dir = tempfile::tempdir().expect("control dir");
    let origin = "https://desk.example.ts.net";
    let mut auth = AuthStore::open(dir.path(), origin.into()).expect("auth store");
    let signing = SigningKey::random(&mut OsRng);
    let public = Base64UrlUnpadded::encode_string(signing.verifying_key().to_public_key_der().expect("SPKI").as_bytes());
    let (code, _) = auth.create_pairing_code().expect("pairing code");
    let device = auth.pair(&code, "Phone", &public).expect("paired");
    let sign = |key: &SigningKey, action: &str, nonce: &str, expires_at: u64| {
        let payload = crate::services::server::vault::Vault::action_payload(origin, &device, action, nonce, expires_at);
        let signature: Signature = key.sign(payload.as_bytes());
        Base64UrlUnpadded::encode_string(&signature.to_bytes())
    };
    assert_eq!(auth.action_challenge(&device, "login"), Err("unknown_action".into()));
    assert_eq!(auth.action_challenge("dev_nobody", "secrets-setup"), Err("unknown_device".into()));

    let (nonce, expires_at) = auth.action_challenge(&device, "secrets-setup").expect("nonce");
    let stranger = SigningKey::random(&mut OsRng);
    assert_eq!(auth.verify_action(&device, "secrets-setup", &nonce, &sign(&stranger, "secrets-setup", &nonce, expires_at)), Err("invalid_signature".into()), "another key");
    assert_eq!(auth.verify_action(&device, "secrets-setup", &nonce, &sign(&signing, "secrets-setup", &nonce, expires_at)), Err("invalid_challenge".into()), "the failed try spent it");

    let (nonce, expires_at) = auth.action_challenge(&device, "secrets-setup").expect("nonce");
    let signature = sign(&signing, "secrets-setup", &nonce, expires_at);
    assert_eq!(auth.verify_action(&device, "secrets-recovery-code", &nonce, &signature), Err("invalid_challenge".into()), "made for another action");
    let (nonce, expires_at) = auth.action_challenge(&device, "secrets-setup").expect("nonce");
    let signature = sign(&signing, "secrets-setup", &nonce, expires_at);
    auth.verify_action(&device, "secrets-setup", &nonce, &signature).expect("signed");
    assert_eq!(auth.verify_action(&device, "secrets-setup", &nonce, &signature), Err("invalid_challenge".into()), "single use");
    // A login challenge's signature is no action signature, and the
    // other way round.
    let (login_nonce, payload, _) = auth.challenge(&device).expect("challenge");
    let login_sig: Signature = signing.sign(payload.as_bytes());
    assert!(auth.verify_action(&device, "secrets-setup", &login_nonce, &Base64UrlUnpadded::encode_string(&login_sig.to_bytes())).is_err());
    // Bounded per device.
    for _ in 0..4 {
        auth.action_challenge(&device, "secrets-recovery-code").expect("nonce");
    }
    assert_eq!(auth.action_challenge(&device, "secrets-recovery-code"), Err("rate_limited".into()));
    auth.revoke(&device).expect("revoke");
    assert!(auth.action_challenges.is_empty(), "a revoked device's nonces go with it");
}

#[test]
fn pairing_login_and_revocation_are_key_bound() {
    let dir = tempfile::tempdir().expect("control dir");
    let mut auth =
        AuthStore::open(dir.path(), "https://desk.example.ts.net".into()).expect("auth store");
    let signing = SigningKey::random(&mut OsRng);
    let public = signing.verifying_key().to_public_key_der().expect("SPKI");
    let public = Base64UrlUnpadded::encode_string(public.as_bytes());
    let (code, _) = auth.create_pairing_code().expect("pairing code");
    let device = auth.pair(&code, "Phone", &public).expect("paired");
    // Paired is not signed in: the desktop's list says which is which.
    assert!(!auth.devices()[0].online);
    let (nonce, payload, _) = auth.challenge(&device).expect("challenge");
    let signature: Signature = signing.sign(payload.as_bytes());
    let signature = Base64UrlUnpadded::encode_string(&signature.to_bytes());
    let (token, _) = auth.login(&device, &nonce, &signature).expect("login");
    assert_eq!(auth.authenticate(&token).as_deref(), Some(device.as_str()));
    assert!(auth.devices()[0].online);
    auth.logout(&token);
    assert!(!auth.devices()[0].online);
    let (nonce, payload, _) = auth.challenge(&device).expect("challenge");
    let signature: Signature = signing.sign(payload.as_bytes());
    let signature = Base64UrlUnpadded::encode_string(&signature.to_bytes());
    let (token, _) = auth.login(&device, &nonce, &signature).expect("login");
    auth.revoke(&device).expect("revoke");
    assert!(auth.authenticate(&token).is_none());
    assert!(auth.devices().is_empty());
}

#[test]
fn an_open_ticket_opens_its_one_url_while_the_session_lives() {
    let (_dir, mut auth) = store();
    let signing = SigningKey::random(&mut OsRng);
    let public = signing.verifying_key().to_public_key_der().expect("SPKI");
    let public = Base64UrlUnpadded::encode_string(public.as_bytes());
    let (code, _) = auth.create_pairing_code().expect("pairing code");
    let device = auth.pair(&code, "Phone", &public).expect("paired");
    let (nonce, payload, _) = auth.challenge(&device).expect("challenge");
    let signature: Signature = signing.sign(payload.as_bytes());
    let signature = Base64UrlUnpadded::encode_string(&signature.to_bytes());
    let (token, _) = auth.login(&device, &nonce, &signature).expect("login");

    assert!(auth.open_ticket("not-a-session", "/a").is_err());
    let ticket = auth.open_ticket(&token, "/api/v1/x?f=1").expect("ticket");
    assert_eq!(auth.redeem_ticket(&ticket, "/api/v1/x?f=1").as_deref(), Some(device.as_str()));
    // Again, for the viewer's second read.
    assert!(auth.redeem_ticket(&ticket, "/api/v1/x?f=1").is_some());
    assert!(auth.redeem_ticket(&ticket, "/api/v1/x?f=2").is_none());
    assert!(auth.redeem_ticket("forged", "/api/v1/x?f=1").is_none());

    auth.tickets.get_mut(&ticket).expect("held").deadline = ago(1);
    assert!(auth.redeem_ticket(&ticket, "/api/v1/x?f=1").is_none());

    let ticket = auth.open_ticket(&token, "/api/v1/x?f=1").expect("ticket");
    auth.logout(&token);
    assert!(auth.redeem_ticket(&ticket, "/api/v1/x?f=1").is_none());
}

fn store() -> (tempfile::TempDir, AuthStore) {
    let dir = tempfile::tempdir().expect("control dir");
    let auth =
        AuthStore::open(dir.path(), "https://desk.example.ts.net".into()).expect("auth store");
    (dir, auth)
}

#[test]
fn a_wrong_pairing_code_does_not_burn_the_outstanding_one() {
    let (_dir, mut auth) = store();
    let signing = SigningKey::random(&mut OsRng);
    let public = signing.verifying_key().to_public_key_der().expect("SPKI");
    let public = Base64UrlUnpadded::encode_string(public.as_bytes());
    let (code, _) = auth.create_pairing_code().expect("pairing code");
    for _ in 0..(PAIR_CODE_ATTEMPTS - 1) {
        assert!(auth.pair("00000000", "Phone", &public).is_err());
    }
    // The real code still works after the wrong guesses.
    auth.pair(&code, "Phone", &public).expect("paired");
}

#[test]
fn a_pairing_code_retires_after_its_attempt_budget() {
    let (_dir, mut auth) = store();
    let signing = SigningKey::random(&mut OsRng);
    let public = signing.verifying_key().to_public_key_der().expect("SPKI");
    let public = Base64UrlUnpadded::encode_string(public.as_bytes());
    let (code, _) = auth.create_pairing_code().expect("pairing code");
    for _ in 0..PAIR_CODE_ATTEMPTS {
        assert!(auth.pair("00000000", "Phone", &public).is_err());
    }
    assert!(auth.pair(&code, "Phone", &public).is_err());
}

#[test]
fn a_pair_flood_cannot_lock_a_paired_device_out_of_login() {
    let (_dir, mut auth) = store();
    let signing = SigningKey::random(&mut OsRng);
    let public = signing.verifying_key().to_public_key_der().expect("SPKI");
    let public = Base64UrlUnpadded::encode_string(public.as_bytes());
    let (code, _) = auth.create_pairing_code().expect("pairing code");
    let device = auth.pair(&code, "Phone", &public).expect("paired");
    // Exhaust the pair budget several times over, as an unauthenticated
    // tailnet peer would.
    for _ in 0..(PAIR_ATTEMPT_BUDGET * 5) {
        let _ = auth.pair("00000000", "Phone", &public);
    }
    let (nonce, payload, _) = auth.challenge(&device).expect("challenge still available");
    let signature: Signature = signing.sign(payload.as_bytes());
    let signature = Base64UrlUnpadded::encode_string(&signature.to_bytes());
    auth.login(&device, &nonce, &signature).expect("login still available");
}

#[test]
fn unknown_device_ids_share_one_bucket_and_cannot_evict_a_real_one() {
    let (_dir, mut auth) = store();
    let signing = SigningKey::random(&mut OsRng);
    let public = signing.verifying_key().to_public_key_der().expect("SPKI");
    let public = Base64UrlUnpadded::encode_string(public.as_bytes());
    let (code, _) = auth.create_pairing_code().expect("pairing code");
    let device = auth.pair(&code, "Phone", &public).expect("paired");
    for index in 0..(MAX_RATE_BUCKETS * 4) {
        let _ = auth.challenge(&format!("made-up-{index}"));
    }
    assert!(auth.attempts.len() <= 3, "buckets: {}", auth.attempts.len());
    auth.challenge(&device).expect("real device still served");
}

#[test]
fn forgetting_all_rotates_the_host_key_without_a_moment_of_empty_file() {
    let (dir, mut auth) = store();
    let before = auth.host_key().to_vec();
    auth.forget_all().expect("forget all");
    let after = auth.host_key().to_vec();
    assert_ne!(before, after);
    assert_eq!(after.len(), 32);
    assert_eq!(fs::read(dir.path().join("host.key")).expect("key file"), after);
    assert!(
        !dir.path().join("host.tmp").exists(),
        "the staging file must be renamed away"
    );
    // The rotated key is what the next start reads.
    let reopened = AuthStore::open(dir.path(), "https://desk.example.ts.net".into())
        .expect("reopen after rotation");
    assert_eq!(reopened.host_key(), after.as_slice());
}

fn paired_login(auth: &mut AuthStore) -> (String, String) {
    let signing = SigningKey::random(&mut OsRng);
    let public = signing.verifying_key().to_public_key_der().expect("SPKI");
    let public = Base64UrlUnpadded::encode_string(public.as_bytes());
    let (code, _) = auth.create_pairing_code().expect("pairing code");
    let device = auth.pair(&code, "Phone", &public).expect("paired");
    let (nonce, payload, _) = auth.challenge(&device).expect("challenge");
    let signature: Signature = signing.sign(payload.as_bytes());
    let signature = Base64UrlUnpadded::encode_string(&signature.to_bytes());
    let (token, _) = auth.login(&device, &nonce, &signature).expect("login");
    (device, token)
}

#[test]
fn a_session_slides_with_every_touch_and_stops_at_the_cap() {
    let (_dir, mut auth) = store();
    let (device, token) = paired_login(&mut auth);
    let t = Instant::now();
    let idle = Duration::from_secs(SESSION_IDLE);
    let slack = Duration::from_secs(2);
    // A fresh login expires one idle window out, not twelve hours.
    let first = auth.sessions[&token].deadline;
    assert!(first + slack >= t + idle && first <= t + idle + slack);
    // Pretend the phone has been quiet for most of the window, then speaks.
    auth.sessions.get_mut(&token).unwrap().deadline = t + Duration::from_secs(30);
    assert_eq!(auth.touch(&token).as_deref(), Some(device.as_str()));
    assert!(auth.sessions[&token].deadline + slack >= t + idle);
    // A plain check does not slide it.
    auth.sessions.get_mut(&token).unwrap().deadline = t + Duration::from_secs(30);
    assert_eq!(auth.authenticate(&token).as_deref(), Some(device.as_str()));
    assert_eq!(auth.sessions[&token].deadline, t + Duration::from_secs(30));
    // Near the cap a touch cannot push past it.
    auth.sessions.get_mut(&token).unwrap().created = t - Duration::from_secs(SESSION_MAX - 60);
    auth.touch(&token).expect("still live");
    let deadline = auth.sessions[&token].deadline;
    assert!(deadline <= t + Duration::from_secs(61) && deadline + slack >= t + Duration::from_secs(60), "{deadline:?}");
    // Past its deadline the token is gone, touched or not.
    auth.sessions.get_mut(&token).unwrap().deadline = ago(1);
    assert!(auth.touch(&token).is_none());
    assert!(auth.authenticate(&token).is_none());
}

/// The host refresher's gate: a signed-in phone counts until its session
/// expires, and a logout ends it at once.
#[test]
fn a_live_session_is_one_that_has_not_expired() {
    let (_dir, mut auth) = store();
    assert!(!auth.has_live_session(), "no phone signed in");
    let (_device, token) = paired_login(&mut auth);
    assert!(auth.has_live_session());
    auth.sessions.get_mut(&token).unwrap().deadline = ago(1);
    assert!(!auth.has_live_session(), "expired, though not yet swept");
    auth.sessions.get_mut(&token).unwrap().deadline = Instant::now() + Duration::from_secs(60);
    assert!(auth.has_live_session());
    auth.logout(&token);
    assert!(!auth.has_live_session());
}

/// The desktop's picker reads the paired phones with no host running:
/// no file is no phone (and nothing is created), a file is read as the
/// store wrote it, without its keys, and a foreign schema is refused.
#[test]
fn paired_devices_read_without_the_host() {
    let dir = tempfile::tempdir().unwrap();
    let control = dir.path().join("mobile-control");
    assert!(read_paired_devices(&control).unwrap().is_empty());
    assert!(!control.exists(), "reading must not create the control dir");

    let mut auth = AuthStore::open(&control, "https://desk.example.ts.net".into()).expect("auth store");
    let (device, _token) = paired_login(&mut auth);
    let read = read_paired_devices(&control).unwrap();
    assert_eq!(read.len(), 1);
    assert_eq!(read[0].id, device);
    assert_eq!(read[0].name, "Phone");
    assert!(!read[0].online, "only the running host knows sessions");
    assert!(!serde_json::to_string(&read).unwrap().contains("public_key"));

    store::write_json_atomic(
        &control.join("devices.json"),
        &serde_json::json!({ "schema": 99, "devices": [] }),
        0o600,
    )
    .unwrap();
    assert!(read_paired_devices(&control).is_err());
}

#[test]
fn a_scope_device_list_is_validated_deduplicated_and_cut_to_paired_phones() {
    let id = |c: char| c.to_string().repeat(27);
    let paired: Vec<AdminDevice> = ['a', 'b']
        .into_iter()
        .map(|c| AdminDevice { id: id(c), name: c.into(), created_at: 1, last_seen_at: None, online: false, hidden_sections: vec![], shell_tabs: false })
        .collect();
    assert_eq!(scope_device_list(&[id('b'), id('a'), id('b')], &paired).unwrap(), vec![id('b'), id('a')]);
    // An unpaired id is dropped; nothing left is refused.
    assert_eq!(scope_device_list(&[id('a'), id('z')], &paired).unwrap(), vec![id('a')]);
    assert!(scope_device_list(&[id('z')], &paired).is_err());
    assert!(scope_device_list(&[], &paired).is_err());
    for bad in ["short", &format!("{}=", "a".repeat(26)), &"a".repeat(28)] {
        assert!(scope_device_list(&[bad.to_string()], &paired).is_err(), "{bad}");
    }
    let many: Vec<String> = (0..=MAX_SCOPE_DEVICES).map(|_| id('a')).collect();
    assert!(scope_device_list(&many, &paired).is_err());
}

#[test]
fn a_minted_device_id_passes_the_scope_list_check() {
    let (_dir, mut auth) = store();
    let (device, _) = paired_login(&mut auth);
    assert!(valid_device_id(&device), "{device}");
}

#[test]
fn hidden_sections_are_validated_stored_in_order_and_survive_a_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let control = dir.path().join("mobile-control");
    let mut auth = AuthStore::open(&control, "https://desk.example.ts.net".into()).expect("auth store");
    let (device, _) = paired_login(&mut auth);
    assert!(auth.set_hidden_sections(&device, &["projects".into()]).is_err());
    assert!(auth.set_hidden_sections("nobody", &["mail".into()]).is_err());
    auth.set_hidden_sections(&device, &["mail".into(), "todo".into(), "mail".into()]).unwrap();
    assert_eq!(auth.hidden_sections(&device), ["todo", "mail"]);
    assert!(auth.hides(&device, "mail") && !auth.hides(&device, "calendar"));
    assert_eq!(auth.devices()[0].hidden_sections, ["todo", "mail"]);

    let reopened = AuthStore::open(&control, "https://desk.example.ts.net".into()).expect("reopen");
    assert!(reopened.hides(&device, "todo"));
    assert_eq!(read_paired_devices(&control).unwrap()[0].hidden_sections, ["todo", "mail"]);
}

/// A new pairing has no shells of its own; the switch is stored and
/// survives a reopen; an unknown device has none.
#[test]
fn a_phones_own_shell_switch_starts_off_and_survives_a_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let control = dir.path().join("mobile-control");
    let mut auth = AuthStore::open(&control, "https://desk.example.ts.net".into()).expect("auth store");
    let (device, _) = paired_login(&mut auth);
    let (other, _) = paired_login(&mut auth);
    assert!(!auth.shells_for(&device) && !auth.shells_for(&other));
    assert!(auth.set_shell_tabs("nobody", true).is_err());
    assert!(!auth.shells_for("nobody"));
    auth.set_shell_tabs(&device, true).unwrap();
    assert!(auth.shells_for(&device) && !auth.shells_for(&other));
    assert!(auth.devices().iter().any(|d| d.id == device && d.shell_tabs));

    let reopened = AuthStore::open(&control, "https://desk.example.ts.net".into()).expect("reopen");
    assert!(reopened.shells_for(&device) && !reopened.shells_for(&other));
    let listed = read_paired_devices(&control).unwrap();
    assert!(listed.iter().any(|d| d.id == device && d.shell_tabs) && listed.iter().any(|d| d.id == other && !d.shell_tabs));
}

#[test]
fn a_paired_phone_can_be_renamed_and_keeps_its_id_across_a_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let control = dir.path().join("mobile-control");
    let mut auth = AuthStore::open(&control, "https://desk.example.ts.net".into()).expect("auth store");
    let (device, _) = paired_login(&mut auth);
    assert!(auth.rename_device("nobody", "x").is_err());
    assert_eq!(auth.rename_device(&device, "   ").unwrap_err(), "device_name_required");
    auth.rename_device(&device, &format!("  {}  ", "n".repeat(80))).unwrap();
    assert_eq!(auth.devices()[0].name, "n".repeat(64));
    auth.rename_device(&device, "Kitchen phone").unwrap();
    let reopened = AuthStore::open(&control, "https://desk.example.ts.net".into()).expect("reopen");
    let listed = reopened.devices();
    assert_eq!((listed[0].id.as_str(), listed[0].name.as_str()), (device.as_str(), "Kitchen phone"));
}

/// A phone paired before the field existed keeps the shells the host-wide
/// switch alone gave it until now.
#[test]
fn a_phone_paired_before_its_own_shell_switch_keeps_shells() {
    let dir = tempfile::tempdir().unwrap();
    let control = dir.path().join("mobile-control");
    let mut auth = AuthStore::open(&control, "https://desk.example.ts.net".into()).expect("auth store");
    let (device, _) = paired_login(&mut auth);
    drop(auth);
    let path = control.join("devices.json");
    let mut file: serde_json::Value = store::read_json(&path).unwrap();
    file["devices"][0].as_object_mut().unwrap().remove("shell_tabs").expect("written by this build");
    store::write_json_atomic(&path, &file, 0o600).unwrap();
    let reopened = AuthStore::open(&control, "https://desk.example.ts.net".into()).expect("reopen");
    assert!(reopened.shells_for(&device));
    assert!(read_paired_devices(&control).unwrap()[0].shell_tabs);
}

#[test]
fn a_phone_kept_out_of_the_calendar_gets_no_reminder() {
    use p256::elliptic_curve::sec1::ToEncodedPoint;
    let (_dir, mut auth) = store();
    let (kept_out, _) = paired_login(&mut auth);
    let (other, _) = paired_login(&mut auth);
    let secret = Base64UrlUnpadded::encode_string(&[7u8; 16]);
    for (device, endpoint) in [(&kept_out, "https://fcm.googleapis.com/a"), (&other, "https://fcm.googleapis.com/b")] {
        let key = p256::SecretKey::random(&mut OsRng).public_key();
        let key = Base64UrlUnpadded::encode_string(key.to_encoded_point(false).as_bytes());
        let prefs = PushPrefs { details: true, calendar: true, agents: super::super::push::AgentNotices::Off };
        auth.push_subscribe(device, endpoint, &key, &secret, prefs).unwrap();
    }
    auth.set_hidden_sections(&kept_out, &["calendar".into()]).unwrap();
    let notice = Notice {
        kind: NoticeKind::Calendar,
        status: None,
        title: "Dentist".into(),
        body: "09:00".into(),
        tag: "raw".into(),
        target: None,
    };
    let out = auth.push_deliveries(&notice, None).unwrap();
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].endpoint, "https://fcm.googleapis.com/b");
}

/// A section name a newer build wrote matches no route here, and must not
/// fail the device file (and every phone's sign-in) with it.
#[test]
fn an_unknown_hidden_section_in_the_file_still_reads() {
    let dir = tempfile::tempdir().unwrap();
    let control = dir.path().join("mobile-control");
    let mut auth = AuthStore::open(&control, "https://desk.example.ts.net".into()).expect("auth store");
    let (device, _) = paired_login(&mut auth);
    drop(auth);
    let path = control.join("devices.json");
    let mut file: serde_json::Value = store::read_json(&path).unwrap();
    file["devices"][0]["hidden_sections"] = serde_json::json!(["notes", "mail"]);
    store::write_json_atomic(&path, &file, 0o600).unwrap();
    let reopened = AuthStore::open(&control, "https://desk.example.ts.net".into()).expect("reopen");
    assert!(reopened.hides(&device, "mail"));
}

#[test]
fn expired_challenges_are_swept_rather_than_accumulating() {
    let (_dir, mut auth) = store();
    let signing = SigningKey::random(&mut OsRng);
    let public = signing.verifying_key().to_public_key_der().expect("SPKI");
    let public = Base64UrlUnpadded::encode_string(public.as_bytes());
    let (code, _) = auth.create_pairing_code().expect("pairing code");
    let device = auth.pair(&code, "Phone", &public).expect("paired");
    for _ in 0..5 {
        auth.challenge(&device).expect("challenge");
    }
    assert_eq!(auth.challenges.len(), 5);
    for challenge in auth.challenges.values_mut() {
        challenge.deadline = ago(1);
    }
    auth.challenge(&device).expect("challenge");
    assert_eq!(auth.challenges.len(), 1);
}
