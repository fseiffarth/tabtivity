use super::*;

/// The wire contract is snake_case and the enums are lowercase strings.
/// A rename here silently breaks `src/types/mail.ts`, which is frozen.
#[test]
fn enums_serialize_as_the_frozen_lowercase_strings() {
    assert_eq!(
        serde_json::to_string(&MailSecurity::Tls).unwrap(),
        "\"tls\""
    );
    assert_eq!(
        serde_json::to_string(&MailSecurity::Starttls).unwrap(),
        "\"starttls\""
    );
    assert_eq!(
        serde_json::to_string(&MailAuthKind::Oauth2).unwrap(),
        "\"oauth2\""
    );
    assert_eq!(
        serde_json::to_string(&MailFolderKind::Inbox).unwrap(),
        "\"inbox\""
    );
    assert_eq!(serde_json::to_string(&MailFlag::Seen).unwrap(), "\"seen\"");
    assert_eq!(
        serde_json::to_string(&MailKeyringState::Available).unwrap(),
        "\"available\""
    );
}

/// `require_vpn` is additive: an account written before it existed reads
/// as not gated, and a stored `true` survives the round trip.
#[test]
fn require_vpn_defaults_off_and_round_trips() {
    let raw = r#"{"id":"a1","label":"L","address":"a@example.com",
            "imap":{"host":"i","port":993,"user":"u","security":"tls"},
            "smtp":{"host":"s","port":465,"user":"u","security":"tls"}}"#;
    let acct: MailAccount = serde_json::from_str(raw).expect("parse");
    assert!(!acct.require_vpn);
    let mut gated = acct.clone();
    gated.require_vpn = true;
    let back: MailAccount =
        serde_json::from_str(&serde_json::to_string(&gated).unwrap()).unwrap();
    assert!(back.require_vpn);
}

#[test]
fn an_account_carries_no_secret_field() {
    let acct = MailAccount {
        id: "a1".into(),
        label: "Personal".into(),
        address: "user@example.com".into(),
        imap: MailServer {
            host: "imap.example.com".into(),
            port: 993,
            user: "user@example.com".into(),
            security: MailSecurity::Tls,
        },
        smtp: MailServer {
            host: "smtp.example.com".into(),
            port: 465,
            user: "user@example.com".into(),
            security: MailSecurity::Tls,
        },
        ..Default::default()
    };
    let raw = serde_json::to_string(&acct).unwrap();
    // Field *names* that would mean a secret is on disk. `save_password`
    // and `auth: "password"` are a flag and a mechanism, not a credential.
    for banned in [
        "\"password\":",
        "\"secret\":",
        "\"token\":",
        "\"passphrase\":",
        "\"refresh_token\":",
    ] {
        assert!(
            !raw.contains(banned),
            "accounts.json must carry no secret field, found {banned} in {raw}"
        );
    }
    assert!(
        raw.contains("\"save_password\":false"),
        "opt-in defaults off"
    );
}

/// A field a newer build wrote must survive an older build reading and
/// rewriting the file — that is the whole job of the `extra` catch-all.
#[test]
fn unknown_fields_round_trip_through_extra() {
    let raw = r#"{"version":1,"accounts":[{"id":"a","label":"L","address":"a@example.com",
            "imap":{"host":"h","port":993,"user":"u"},"smtp":{"host":"h","port":465,"user":"u"},
            "future_knob":42}],"future_top":"x"}"#;
    let parsed: MailAccounts = serde_json::from_str(raw).unwrap();
    let out = serde_json::to_string(&parsed).unwrap();
    assert!(out.contains("future_knob"), "{out}");
    assert!(out.contains("future_top"), "{out}");
}

#[test]
fn optional_fields_are_omitted_rather_than_null() {
    let acct = MailAccount::default();
    let raw = serde_json::to_string(&acct).unwrap();
    assert!(!raw.contains("display_name"), "{raw}");
    assert!(!raw.contains("signature"), "{raw}");
    assert!(!raw.contains("check_interval_min"), "{raw}");
}
