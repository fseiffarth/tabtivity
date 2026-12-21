use super::*;

/// The priority mark and its provenance are stored as fixed literals and
/// read back strictly: `parse` is the inverse of `as_str` for every
/// variant, and anything else — a future value, a case slip, corruption —
/// reads as *no mark* rather than a guess.
#[test]
fn priority_and_source_literals_round_trip_and_garbage_reads_as_unmarked() {
    for p in [MailPriority::Important, MailPriority::Urgent] {
        assert_eq!(MailPriority::parse(p.as_str()), Some(p));
        assert_eq!(serde_json::to_value(p).unwrap(), p.as_str());
    }
    assert_eq!(MailPriority::parse("Important"), None);
    assert_eq!(MailPriority::parse(""), None);
    assert_eq!(MailPriority::parse("critical"), None);
    for s in [MailPrioritySource::User, MailPrioritySource::Filter, MailPrioritySource::Model] {
        assert_eq!(MailPrioritySource::parse(s.as_str()), Some(s));
        assert_eq!(serde_json::to_value(s).unwrap(), s.as_str());
    }
    assert_eq!(MailPrioritySource::parse("ai"), None);
    assert_eq!(MailAiClassifyReport::new(true).source, "model");
}

/// The folder-kind column literal and the wire enum are the same word for
/// every variant, and an unknown literal folds to `Other` instead of
/// failing the folder list.
#[test]
fn folder_kind_literals_match_the_wire_and_unknowns_fold_to_other() {
    for kind in [
        MailFolderKind::Inbox,
        MailFolderKind::Sent,
        MailFolderKind::Drafts,
        MailFolderKind::Trash,
        MailFolderKind::Junk,
        MailFolderKind::Archive,
        MailFolderKind::Other,
    ] {
        assert_eq!(MailFolderKind::from_str_lossy(kind.as_str()), kind);
        assert_eq!(serde_json::to_value(kind).unwrap(), kind.as_str());
    }
    assert_eq!(MailFolderKind::from_str_lossy("Inbox"), MailFolderKind::Other);
    assert_eq!(MailFolderKind::from_str_lossy("spam"), MailFolderKind::Other);
    assert_eq!(MailFolderKind::default(), MailFolderKind::Other);
}

/// `Authentication-Results` tokens arrive in whatever case and spacing the
/// receiver wrote; the verdict reader normalizes both, and never invents
/// a pass for a word it does not know.
#[test]
fn auth_verdict_tokens_are_case_and_whitespace_insensitive() {
    assert_eq!(MailAuthVerdict::from_token("PASS"), MailAuthVerdict::Pass);
    assert_eq!(MailAuthVerdict::from_token(" softfail "), MailAuthVerdict::SoftFail);
    assert_eq!(MailAuthVerdict::from_token("TempError"), MailAuthVerdict::TempError);
    assert_eq!(MailAuthVerdict::from_token("none"), MailAuthVerdict::None);
    assert_eq!(MailAuthVerdict::from_token("passed"), MailAuthVerdict::Unknown);
    assert_eq!(MailAuthVerdict::from_token(""), MailAuthVerdict::Unknown);
}

/// A flag's IMAP name and its SQL column are fixed per variant: the column
/// is a bare identifier (it is interpolated into SQL) and the IMAP flag
/// is the backslash-prefixed system flag.
#[test]
fn mail_flag_columns_are_bare_identifiers_and_imap_flags_are_system_flags() {
    for flag in [MailFlag::Seen, MailFlag::Flagged, MailFlag::Answered, MailFlag::Deleted] {
        assert!(flag.column().bytes().all(|b| b.is_ascii_lowercase()), "{flag:?}");
        assert!(flag.imap_flag().starts_with('\\'), "{flag:?}");
        assert_eq!(flag.imap_flag()[1..].to_ascii_lowercase(), flag.column());
        assert_eq!(serde_json::to_value(flag).unwrap(), flag.column());
    }
    for field in [
        MailFilterField::Subject,
        MailFilterField::Sender,
        MailFilterField::Recipients,
        MailFilterField::Preview,
    ] {
        assert_eq!(serde_json::to_value(field).unwrap(), field.as_str());
    }
}

/// `is_empty` is what decides whether an account stores `None` or an
/// object: any set field, and any unknown key, makes the prefs worth
/// keeping.
#[test]
fn ai_prefs_are_empty_only_when_nothing_was_ever_set() {
    let untouched: MailAiPrefs = serde_json::from_str("{}").unwrap();
    assert!(untouched.is_empty());
    let one: MailAiPrefs = serde_json::from_str(r#"{"summarize":false}"#).unwrap();
    assert!(!one.is_empty(), "an explicit off is still a setting");
    let foreign: MailAiPrefs = serde_json::from_str(r#"{"future_knob":1}"#).unwrap();
    assert!(!foreign.is_empty(), "a newer build's key must not be dropped");
}

/// `autocomplete` round-trips with and without the field: absent stays
/// absent (⇒ on) and is not written back; an explicit value survives; a
/// build that does not know the field would keep it in `extra`.
#[test]
fn ai_autocomplete_pref_round_trips_and_absent_is_none() {
    let absent: MailAiPrefs = serde_json::from_str(r#"{"summarize":true}"#).unwrap();
    assert_eq!(absent.autocomplete, None);
    assert!(!serde_json::to_string(&absent).unwrap().contains("autocomplete"));
    for (raw, want) in [(r#"{"autocomplete":false}"#, false), (r#"{"autocomplete":true}"#, true)] {
        let prefs: MailAiPrefs = serde_json::from_str(raw).unwrap();
        assert_eq!(prefs.autocomplete, Some(want));
        assert!(!prefs.is_empty(), "an explicit value is a setting");
        assert!(prefs.extra.is_empty(), "the field is not an extra passenger");
        assert_eq!(serde_json::to_string(&prefs).unwrap(), raw);
    }
}

/// The sync summary reports how many marks a filter made and omits an
/// absent error rather than writing null.
#[test]
fn sync_summary_omits_an_absent_error() {
    let ok = MailSyncSummary {
        account_id: "a".into(),
        folders: 3,
        new_messages: 2,
        filtered: 1,
        error: None,
    };
    let out = serde_json::to_value(&ok).unwrap();
    assert!(out.get("error").is_none());
    assert_eq!(out["filtered"], 1);
    assert_eq!(MailSyncSummary::default().filtered, 0);
}
