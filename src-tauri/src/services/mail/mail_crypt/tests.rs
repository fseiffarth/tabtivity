use super::*;

fn key() -> Key {
    Key::from_bytes([7u8; 32])
}

/// Hosted plan §6.8: a device-mode store opens with the KEK derived from
/// the released K and with nothing else — the key file alone (a backup)
/// is useless, and a locked K reads as "locked", not as an error.
#[test]
fn a_device_mode_store_opens_only_with_the_released_key() {
    use crate::services::server::secrets::MasterKey;
    let dir = tempfile::tempdir().unwrap();
    let k = MasterKey::generate();
    let keys = enable_with_device(dir.path(), &device_kek_from(&k)).unwrap();
    let file = read_key_file(dir.path()).unwrap().unwrap();
    assert_eq!(file.mode, UnlockMode::Device);
    assert!(!std::fs::read_to_string(key_file_path(dir.path())).unwrap().contains(&B64.encode(k.bytes())));
    match unlock_device_with(&file, Some(device_kek_from(&k))) {
        Unlock::Ready(opened) => assert_eq!(opened.master.as_bytes(), keys.master.as_bytes()),
        other => panic!("{other:?}"),
    }
    assert!(matches!(unlock_device_with(&file, None), Unlock::Unavailable(why) if why == DEVICE_LOCKED));
    let other = MasterKey::generate();
    assert!(matches!(unlock_device_with(&file, Some(device_kek_from(&other))), Unlock::Unavailable(_)));
    assert!(enable_with_device(dir.path(), &device_kek_from(&k)).is_err(), "never over an existing key file");
    // The desktop has no vault: `unlock` says locked rather than reaching
    // for a keychain the mode does not use.
    assert!(matches!(unlock(dir.path()), Unlock::Unavailable(why) if why == DEVICE_LOCKED));
}

#[test]
fn a_sealed_value_round_trips() {
    let k = key();
    let aad = field_aad("acct", "messages", "subject", "row-1");
    let sealed = seal(&k, &aad, b"Quarterly numbers");
    assert_ne!(&sealed[..], b"Quarterly numbers");
    let out = open(&k, &aad, &sealed).unwrap();
    assert_eq!(out.as_slice(), b"Quarterly numbers");
}

#[test]
fn the_envelope_has_the_documented_shape() {
    let sealed = seal(&key(), b"", b"x");
    assert_eq!(&sealed[..4], MAGIC);
    assert_eq!(sealed[4], ENVELOPE_VERSION);
    assert_eq!(sealed[5], ALG_XCHACHA20_POLY1305);
    assert_eq!(sealed.len(), 1 + OVERHEAD);
}

#[test]
fn two_seals_of_the_same_plaintext_differ() {
    let k = key();
    assert_ne!(seal(&k, b"", b"same"), seal(&k, b"", b"same"));
}

/// The relocation attack the AAD exists to stop: an attacker with disk write
/// access moves message A's sealed body onto message B's row. The tag is
/// still valid — it is just valid for a different AAD.
#[test]
fn a_sealed_value_cannot_be_relocated_to_another_row() {
    let k = key();
    let a = field_aad("acct", "bodies_cache", "text", "message-a");
    let b = field_aad("acct", "bodies_cache", "text", "message-b");
    let sealed = seal(&k, &a, b"the salary review");
    assert_eq!(open(&k, &b, &sealed), Err(CryptError::NotAuthentic));
    assert!(open(&k, &a, &sealed).is_ok(), "the right row still opens");
}

#[test]
fn a_value_cannot_be_moved_between_columns_or_accounts() {
    let k = key();
    let subject = field_aad("acct", "messages", "subject", "row-1");
    let preview = field_aad("acct", "messages", "preview", "row-1");
    let other_account = field_aad("other", "messages", "subject", "row-1");
    let sealed = seal(&k, &subject, b"hello");
    assert_eq!(open(&k, &preview, &sealed), Err(CryptError::NotAuthentic));
    assert_eq!(
        open(&k, &other_account, &sealed),
        Err(CryptError::NotAuthentic)
    );
}

#[test]
fn the_field_aad_separator_cannot_be_forged_by_the_inputs() {
    // Same concatenation, different split. NUL separators keep these apart.
    assert_ne!(
        field_aad("a", "messages", "subject", "1"),
        field_aad("a", "messagessubject", "", "1")
    );
}

#[test]
fn a_wrong_key_fails_the_same_way_a_tampered_value_does() {
    let sealed = seal(&key(), b"aad", b"payload");
    let other = Key::from_bytes([9u8; 32]);
    assert_eq!(open(&other, b"aad", &sealed), Err(CryptError::NotAuthentic));

    let mut tampered = sealed.clone();
    let last = tampered.len() - 1;
    tampered[last] ^= 1;
    assert_eq!(
        open(&key(), b"aad", &tampered),
        Err(CryptError::NotAuthentic)
    );
}

#[test]
fn a_non_envelope_is_reported_as_such_and_not_as_a_key_failure() {
    let k = key();
    assert_eq!(open(&k, b"", b""), Err(CryptError::NotAnEnvelope));
    assert_eq!(
        open(&k, b"", b"a plaintext subject line"),
        Err(CryptError::NotAnEnvelope)
    );
    // Right magic, too short to hold a nonce and a tag.
    assert_eq!(
        open(&k, b"", b"ELMC\x01\x01"),
        Err(CryptError::NotAnEnvelope)
    );
}

#[test]
fn a_future_version_or_algorithm_is_refused_rather_than_misread() {
    let k = key();
    let mut sealed = seal(&k, b"", b"x");
    sealed[4] = 2;
    assert_eq!(
        open(&k, b"", &sealed),
        Err(CryptError::UnsupportedVersion(2))
    );

    let mut sealed = seal(&k, b"", b"x");
    sealed[5] = 2;
    assert_eq!(
        open(&k, b"", &sealed),
        Err(CryptError::UnsupportedAlgorithm(2))
    );
}

#[test]
fn looks_sealed_separates_plaintext_from_envelopes() {
    assert!(looks_sealed(&seal(&key(), b"", b"x")));
    assert!(!looks_sealed(b"Re: your invoice"));
    assert!(!looks_sealed(b""));
}

#[test]
fn subkeys_are_distinct_and_deterministic() {
    let keys = MailKeys::derive(Key::from_bytes([1u8; 32]));
    let again = MailKeys::derive(Key::from_bytes([1u8; 32]));
    assert_eq!(keys.field.as_bytes(), again.field.as_bytes());
    for (a, b) in [
        (&keys.field, &keys.blob),
        (&keys.field, &keys.addr),
        (&keys.field, &keys.name),
        (&keys.field, &keys.wrap),
        (&keys.blob, &keys.addr),
        (&keys.name, &keys.wrap),
    ] {
        assert_ne!(a.as_bytes(), b.as_bytes(), "subkeys must not collide");
    }
    let other = MailKeys::derive(Key::from_bytes([2u8; 32]));
    assert_ne!(keys.field.as_bytes(), other.field.as_bytes());
}

#[test]
fn blob_ids_dedupe_by_content_and_hide_it() {
    let addr = Key::from_bytes([3u8; 32]);
    let a = blob_id(&addr, b"attachment bytes");
    assert_eq!(a, blob_id(&addr, b"attachment bytes"), "dedupe still works");
    assert_eq!(
        a.len(),
        64,
        "still 64 hex chars, so get_blob's check is unchanged"
    );
    assert!(a.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_ne!(a, blob_id(&addr, b"other bytes"));
    // The point of keying it: the same file under a different store is a
    // different name, so a directory listing confirms nothing.
    assert_ne!(a, blob_id(&Key::from_bytes([4u8; 32]), b"attachment bytes"));
}

#[test]
fn name_digests_preserve_equality_and_nothing_else() {
    let name = Key::from_bytes([5u8; 32]);
    assert_eq!(
        name_digest(&name, "a1", "INBOX"),
        name_digest(&name, "a1", "INBOX")
    );
    assert_ne!(
        name_digest(&name, "a1", "INBOX"),
        name_digest(&name, "a2", "INBOX")
    );
    assert_ne!(
        name_digest(&name, "a1", "INBOX"),
        name_digest(&name, "a1", "Sent")
    );
}

// ── Key file ────────────────────────────────────────────────────────────

#[test]
fn a_passphrase_store_opens_with_the_passphrase_and_not_without() {
    let dir = tempfile::tempdir().unwrap();
    // The default parameters are 64 MiB and slow on purpose; the round-trip
    // is what is under test, not the cost, so this writes a cheap file by
    // hand through the same code path.
    let keys = enable_with_cheap_kdf(dir.path(), "correct horse");
    let field = keys.field.as_bytes().to_vec();
    drop(keys);

    let back = unlock_with_passphrase(dir.path(), "correct horse").unwrap();
    assert_eq!(
        back.field.as_bytes().to_vec(),
        field,
        "same master, same subkeys"
    );
    assert!(unlock_with_passphrase(dir.path(), "wrong horse").is_err());
}

#[test]
fn a_passphrase_store_asks_for_one_rather_than_degrading() {
    let dir = tempfile::tempdir().unwrap();
    enable_with_cheap_kdf(dir.path(), "pw");
    assert!(matches!(unlock(dir.path()), Unlock::NeedsPassphrase));
}

#[test]
fn an_unencrypted_store_reports_disabled() {
    let dir = tempfile::tempdir().unwrap();
    assert!(!is_enabled(dir.path()));
    assert!(matches!(unlock(dir.path()), Unlock::Disabled));
}

#[test]
fn a_key_file_from_the_future_degrades_rather_than_guessing() {
    let dir = tempfile::tempdir().unwrap();
    enable_with_cheap_kdf(dir.path(), "pw");
    let mut file = read_key_file(dir.path()).unwrap().unwrap();
    file.version = 99;
    write_key_file(dir.path(), &file).unwrap();
    assert!(matches!(unlock(dir.path()), Unlock::Unavailable(_)));
}

#[test]
fn kdf_parameters_survive_the_key_file_and_are_what_unlock_uses() {
    let dir = tempfile::tempdir().unwrap();
    let cheap = KdfParams {
        m_cost: 8,
        t_cost: 1,
        p_cost: 1,
    };
    let keys = enable_with_cheap_kdf(dir.path(), "pw");
    drop(keys);
    let file = read_key_file(dir.path()).unwrap().unwrap();
    assert_eq!(
        file.kdf, cheap,
        "the parameters used must be the ones recorded"
    );
    // Reading it back with the recorded parameters is the only way the
    // unlock can succeed; if `unlock_with_passphrase` ignored them and used
    // the defaults it would derive a different KEK and fail.
    assert!(unlock_with_passphrase(dir.path(), "pw").is_ok());
}

#[test]
fn enabling_twice_refuses_rather_than_destroying_the_store() {
    let dir = tempfile::tempdir().unwrap();
    enable_with_cheap_kdf(dir.path(), "pw");
    assert!(enable_with_passphrase(dir.path(), "another").is_err());
}

/// `enable_with_passphrase` with parameters cheap enough for a test suite.
/// Everything else about the path — salt, wrap, file layout — is identical,
/// which is what makes the assertions above mean anything.
fn enable_with_cheap_kdf(dir: &Path, passphrase: &str) -> MailKeys {
    enable_with_cheap_kdf_for(&crate::brand::PAIR, dir, passphrase)
}

/// The same for a build with the brand pair `pair`.
fn enable_with_cheap_kdf_for(pair: &crate::brand::Pair, dir: &Path, passphrase: &str) -> MailKeys {
    let labels = LabelSet::current(pair);
    let master = Key::random().unwrap();
    let salt = fresh_salt().unwrap();
    let kdf = KdfParams {
        m_cost: 8,
        t_cost: 1,
        p_cost: 1,
    };
    let kek = derive_passphrase_kek(passphrase, &salt, kdf).unwrap();
    let file = MailKeyFile {
        version: KEY_FILE_VERSION,
        mode: UnlockMode::Passphrase,
        kdf,
        salt: B64.encode(&salt),
        wrapped: B64.encode(seal(&kek, labels.wrap_aad.as_bytes(), master.as_bytes())),
        labels: labels.key_file_entry(pair),
        previous: Vec::new(),
    };
    write_key_file(dir, &file).unwrap();
    MailKeys::derive_with(master, labels)
}

/// A build before the rename: both halves of its pair are the old name.
const BEFORE: crate::brand::Pair = crate::brand::Pair {
    cur: crate::brand::LEGACY,
    legacy: crate::brand::LEGACY,
};
/// A build after it, under an invented name.
const RENAMED: crate::brand::Pair = crate::brand::Pair {
    cur: crate::brand::Forms { display: "Newname", slug: "newname", upper: "NEWNAME" },
    legacy: crate::brand::LEGACY,
};

/// One value of each kind a store holds, sealed under `keys`.
fn sealed_records(keys: &MailKeys) -> Vec<(&'static str, Vec<u8>, Vec<u8>)> {
    let field = field_aad("acct", "messages", "subject", "m1");
    let blob_bytes = b"attachment bytes".to_vec();
    let blob = blob_aad(&blob_id(&keys.addr, &blob_bytes));
    vec![
        ("field", field.clone(), seal(&keys.field, &field, b"Re: the contract")),
        ("blob", blob.clone(), seal(&keys.blob, &blob, &blob_bytes)),
        ("accounts", accounts_aad(), seal(&keys.field, &accounts_aad(), b"[{\"id\":\"acct\"}]")),
        ("keyring", b"pgp".to_vec(), seal(&keys.wrap, b"pgp", b"secret key material")),
    ]
}

fn opens_all(keys: &MailKeys, records: &[(&'static str, Vec<u8>, Vec<u8>)]) -> bool {
    records.iter().all(|(kind, aad, sealed)| {
        let key = match *kind {
            "blob" => &keys.blob,
            "keyring" => &keys.wrap,
            _ => &keys.field,
        };
        open(key, aad, sealed).is_ok()
    })
}

/// THE property of the label sets: a store an older build wrote opens,
/// every record of it, after the app was renamed — because its key file
/// names no set and that is read as the old name's. Nothing in the store
/// is rewritten to get there.
#[test]
fn a_store_written_before_a_rename_opens_after_it_untouched() {
    use crate::services::brand_migration::hits;
    let dir = tempfile::tempdir().unwrap();
    let before = enable_with_cheap_kdf_for(&BEFORE, dir.path(), "pw");
    let records = sealed_records(&before);
    let name_digest_before = name_digest(&before.name, "acct", "INBOX");
    let key_file = std::fs::read(key_file_path(dir.path())).unwrap();
    assert!(!String::from_utf8_lossy(&key_file).contains("labels"));

    let _ = hits::taken();
    let after = unlock_with_passphrase_for(&RENAMED, dir.path(), "pw").expect("unlocks");
    assert_eq!(hits::taken(), ["mail-labels"]);
    assert!(opens_all(&after, &records));
    assert_eq!(name_digest(&after.name, "acct", "INBOX"), name_digest_before);
    assert_eq!(blob_id(&after.addr, b"x"), blob_id(&before.addr, b"x"));
    assert_eq!(*after.labels, LabelSet::of(&crate::brand::LEGACY));
    // Unlocking wrote nothing.
    assert_eq!(std::fs::read(key_file_path(dir.path())).unwrap(), key_file);
}

/// A store the renamed build creates is written under the current set,
/// says so in its key file, and shares no subkey with the old set.
#[test]
fn a_store_created_after_a_rename_uses_the_current_labels() {
    use crate::services::brand_migration::hits;
    let dir = tempfile::tempdir().unwrap();
    let created = enable_with_cheap_kdf_for(&RENAMED, dir.path(), "pw");
    let file = read_key_file(dir.path()).unwrap().unwrap();
    assert_eq!(file.labels.as_deref(), Some("newname/mail/v1/"));
    let records = sealed_records(&created);

    let _ = hits::taken();
    let reopened = unlock_with_passphrase_for(&RENAMED, dir.path(), "pw").expect("unlocks");
    assert!(hits::taken().is_empty());
    assert!(opens_all(&reopened, &records));
    assert_eq!(*reopened.labels, LabelSet::current(&RENAMED));

    // The same master under the old set gives other keys altogether.
    let master = || Key::from_bytes([3u8; 32]);
    let old = MailKeys::derive_with(master(), LabelSet::of(&crate::brand::LEGACY));
    let new = MailKeys::derive_with(master(), LabelSet::current(&RENAMED));
    for (a, b) in [
        (&old.field, &new.field),
        (&old.blob, &new.blob),
        (&old.addr, &new.addr),
        (&old.name, &new.name),
        (&old.wrap, &new.wrap),
    ] {
        assert_ne!(a.as_bytes(), b.as_bytes());
    }
    // And the build before the rename cannot open it by mistake: it does
    // not know the set the file names.
    assert!(unlock_with_passphrase_for(&BEFORE, dir.path(), "pw").is_err());
}

/// A key file is editable by anyone who can write the mail folder: a
/// label set this build does not know is refused, not derived from.
#[test]
fn an_unknown_label_set_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    enable_with_cheap_kdf_for(&RENAMED, dir.path(), "pw");
    let mut file = read_key_file(dir.path()).unwrap().unwrap();
    file.labels = Some("someone-else/mail/v1/".into());
    write_key_file(dir.path(), &file).unwrap();
    let error = unlock_with_passphrase_for(&RENAMED, dir.path(), "pw").unwrap_err();
    assert!(error.contains("label set"), "{error}");
}

/// While the name is unchanged: the key file has no `labels` entry (the
/// format older builds read), the labels are what they always were, and
/// no store counts as being on old labels.
#[test]
fn with_the_name_unchanged_the_key_file_and_the_labels_are_what_they_were() {
    let pair = crate::brand::PAIR;
    if pair.renamed() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let keys = enable_with_cheap_kdf(dir.path(), "pw");
    let file = String::from_utf8(std::fs::read(key_file_path(dir.path())).unwrap()).unwrap();
    assert!(!file.contains("labels"), "{file}");
    assert!(!keys.on_legacy_labels());
    let labels = LabelSet::current(&pair);
    assert_eq!(labels.label("field"), crate::brand::mail_label("field"));
    assert_eq!(labels.wrap_aad, crate::brand::MAIL_WRAP_AAD);
    assert_eq!(labels, LabelSet::of(&crate::brand::LEGACY));
    // Derived exactly as before this module knew of label sets.
    let hk = Hkdf::<Sha256>::new(None, &[5u8; 32]);
    let derived = MailKeys::derive(Key::from_bytes([5u8; 32]));
    assert_eq!(
        derived.field.as_bytes(),
        subkey(&hk, &crate::brand::mail_label("field")).as_bytes()
    );
    assert_eq!(
        derived.wrap.as_bytes(),
        subkey(&hk, &crate::brand::mail_label("wrap")).as_bytes()
    );
}
