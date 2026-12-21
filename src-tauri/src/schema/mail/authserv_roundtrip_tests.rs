use super::*;

/// `authserv_id` is the input to a trust decision, and it sits beside a
/// `#[serde(flatten)]` catch-all — the classic place for a field to be
/// swallowed and silently become `None`, which reads as "not configured"
/// and shows no verdict at all. Found missing from `accounts.json` in live
/// QA, so both directions are pinned here.
#[test]
fn authserv_id_survives_a_json_round_trip() {
    let mut account = MailAccount {
        id: "a1".into(),
        authserv_id: Some("mx.google.com".into()),
        ..Default::default()
    };
    let json = serde_json::to_string(&account).unwrap();
    assert!(json.contains("authserv_id"), "not serialized: {json}");
    let back: MailAccount = serde_json::from_str(&json).unwrap();
    assert_eq!(back.authserv_id.as_deref(), Some("mx.google.com"));
    assert!(
        !back.extra.contains_key("authserv_id"),
        "swallowed by the catch-all"
    );

    // And the value the frontend actually sends: a camelCase-free object
    // with the field present among unknown extras.
    let wire = r#"{"id":"a1","label":"","address":"","imap":{"host":"","port":993,"user":"","security":"tls"},"smtp":{"host":"","port":465,"user":"","security":"tls"},"auth":"password","save_password":false,"authserv_id":"mx.google.com","somethingNew":1}"#;
    let parsed: MailAccount = serde_json::from_str(wire).unwrap();
    assert_eq!(parsed.authserv_id.as_deref(), Some("mx.google.com"));
    assert!(parsed.extra.contains_key("somethingNew"));

    // Clearing it must round-trip as absent, not as an empty string.
    account.authserv_id = None;
    let json = serde_json::to_string(&account).unwrap();
    assert!(!json.contains("authserv_id"), "{json}");
}
