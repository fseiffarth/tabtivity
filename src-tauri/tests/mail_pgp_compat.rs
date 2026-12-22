//! What an earlier `pgp` release wrote must stay readable: the keys in the
//! keyring, the mail encrypted to them and the signatures they made.
//!
//! `fixtures/mail/pgp_0_20/` was made once with pgp 0.20.0, the version the
//! first keyrings were written with, and is frozen: a file remade with a newer
//! `pgp` would only prove that the library reads its own output. If a test here
//! fails after an update, the library is what changed. Do not regenerate the
//! fixture and do not relax the assertion: a user's stored key would fail the
//! same way.
//!
//! The keys are throwaway test keys, made for this directory and used nowhere
//! else. `*_secret.b64` holds a key the way the keyring stores it, base64 of
//! the binary packets. `docs/pgp_drag_bump_handoff.md` has the source of the
//! generator.
//!
//! From `pgp` itself only calls that are the same in 0.20 and 0.23 are used, and
//! none that takes a random number generator, so this file compiles unchanged on
//! both.

use std::path::Path;

use app_lib::services::mail_crypt::{side_files, Key, MailKeys};
use app_lib::services::mail_crypto::{DecryptError, SignerTrust, VerifyOutcome};
use app_lib::services::mail_pgp::{keyring_plaintext, write_keyring_plaintext, PgpKeyring};
use base64::Engine as _;
use pgp::composed::{Deserializable as _, SignedSecretKey};
use pgp::ser::Serialize as _;
use pgp::types::KeyDetails as _;

/// What the fixture's messages hold and its signatures cover. A constant rather
/// than a file: `.gitattributes` checks text out with LF, and a text signature
/// is over CRLF.
const BODY: &[u8] = b"Content-Type: text/plain; charset=utf-8\r\n\r\nGr\xc3\xbc\xc3\x9fe from the previous library.\r\n\r\n-- \r\nA line that ends in a space \r\n";

/// One of the two frozen keys, with everything recorded about it.
struct Frozen {
    /// The files' prefix, and the local part of the key's address.
    name: &'static str,
    fingerprint: &'static str,
    algorithm: &'static str,
}

const CURVE: Frozen = Frozen {
    name: "curve",
    fingerprint: "B998F2773AAD1DCE6B7D7C0679FF0BB561147233",
    algorithm: "Curve25519",
};

const RSA: Frozen = Frozen {
    name: "rsa",
    fingerprint: "D0A5BCE37E7021F708B70E7426E0876D6B476773",
    algorithm: "RSA",
};

impl Frozen {
    fn file(&self, suffix: &str) -> String {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("mail")
            .join("pgp_0_20")
            .join(format!("{}_{suffix}", self.name));
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
    }

    /// The key's binary packets, as a keyring entry holds them.
    fn material(&self) -> Vec<u8> {
        base64::engine::general_purpose::STANDARD
            .decode(self.file("secret.b64").trim())
            .unwrap()
    }

    fn address(&self) -> String {
        format!("{}@example.org", self.name)
    }

    /// A keyring that holds this key and has it bound to `ACCOUNT`, so it can
    /// sign as well as decrypt.
    fn bound_ring(&self) -> (tempfile::TempDir, PgpKeyring) {
        let (dir, ring) = keyring();
        ring.import(&self.material()).unwrap();
        let address = self.address();
        ring.bind_account(self.fingerprint, ACCOUNT, true, &address, std::slice::from_ref(&address), true)
            .unwrap();
        (dir, ring)
    }
}

const ACCOUNT: &str = "acct";
const NEW_ADDRESS: &str = "new@example.org";

fn keyring() -> (tempfile::TempDir, PgpKeyring) {
    let dir = tempfile::tempdir().unwrap();
    let keys = MailKeys::derive(Key::from_bytes([20; 32]));
    let ring = PgpKeyring::open(dir.path(), &keys, *side_files()).unwrap();
    (dir, ring)
}

/// A keyring with a key of its own, made by the library now linked.
fn new_ring() -> (tempfile::TempDir, PgpKeyring, String) {
    let (dir, ring) = keyring();
    let fingerprint = ring.generate("New", NEW_ADDRESS, ACCOUNT).unwrap().fingerprint;
    (dir, ring, fingerprint)
}

fn give_public_key(from: &PgpKeyring, fingerprint: &str, to: &PgpKeyring) {
    let armored = from.export_public(fingerprint).unwrap();
    to.import(armored.as_bytes()).unwrap();
}

/// Good, by exactly this key, and no more trusted than an import may be.
#[track_caller]
fn assert_known_good(outcome: VerifyOutcome, fingerprint: &str, address: &str) {
    assert_eq!(
        outcome,
        VerifyOutcome::Good {
            fingerprint: fingerprint.to_string(),
            identity: Some(address.to_string()),
            trust: SignerTrust::Known,
        }
    );
}

fn tampered(body: &[u8]) -> Vec<u8> {
    let mut changed = body.to_vec();
    let at = changed.iter().position(|b| *b == b'p').unwrap();
    changed[at] = b'q';
    changed
}

/// `from` writes to `to_address` and signs; `to` reads it and checks who signed.
/// Each already holds the other's public key.
#[track_caller]
fn assert_mail_crosses(
    from: &PgpKeyring,
    from_fingerprint: &str,
    from_address: &str,
    to: &PgpKeyring,
    to_address: &str,
) {
    let message = from.encrypt_to(ACCOUNT, &[to_address.to_string()], BODY).unwrap();
    assert_eq!(to.decrypt_message(message.as_bytes()).unwrap().as_slice(), BODY);

    let signature = from.sign_detached(ACCOUNT, BODY).unwrap();
    assert_known_good(to.verify_detached(BODY, signature.as_bytes()), from_fingerprint, from_address);
    assert_eq!(to.verify_detached(&tampered(BODY), signature.as_bytes()), VerifyOutcome::Bad);
}

/// The frozen key imports with what was recorded about it, opens the frozen
/// message and vouches for the frozen signature, and nobody else can do either.
#[track_caller]
fn assert_still_reads_and_vouches(frozen: &Frozen) {
    let (_d, ring) = keyring();
    ring.import(&frozen.material()).unwrap();

    let info = ring.get(frozen.fingerprint).unwrap().expect("the key is listed under its old fingerprint");
    assert_eq!(info.fingerprint, frozen.fingerprint);
    assert_eq!(info.algorithm, frozen.algorithm);
    assert_eq!(info.addresses, vec![frozen.address()]);
    assert!(info.secret);
    assert!(!info.revoked);
    assert!(!info.expired);
    assert_eq!(ring.list().unwrap().len(), 1);

    let message = frozen.file("message.asc");
    assert_eq!(ring.decrypt_message(message.as_bytes()).unwrap().as_slice(), BODY);

    let signature = frozen.file("signature.asc");
    assert_known_good(ring.verify_detached(BODY, signature.as_bytes()), frozen.fingerprint, &frozen.address());
    assert_eq!(ring.verify_detached(&tampered(BODY), signature.as_bytes()), VerifyOutcome::Bad);

    // Without the key: an empty keyring, and one that holds only another key.
    let (_d2, empty) = keyring();
    let (_d3, other, _) = new_ring();
    for without in [&empty, &other] {
        let refused = without.decrypt_message(message.as_bytes()).map(|plain| plain.len());
        assert!(
            matches!(refused, Err(DecryptError::NoKey | DecryptError::Failed)),
            "decrypted without the key: {refused:?}"
        );
        let unsure = without.verify_detached(BODY, signature.as_bytes());
        assert!(matches!(unsure, VerifyOutcome::NoKey { .. }), "{unsure:?}");
    }
}

/// The keyring stores a key as its packets and names it by its fingerprint. A
/// library that wrote either differently would orphan the entry: bindings,
/// ticks and lookups all go by the fingerprint.
#[test]
fn stored_key_material_reads_back_byte_for_byte() {
    for frozen in [&CURVE, &RSA] {
        let material = frozen.material();
        let key = SignedSecretKey::from_bytes(material.as_slice()).unwrap();
        assert!(key.to_bytes().unwrap() == material, "{}: re-serialised differently", frozen.name);
        let fingerprint: String = key.fingerprint().as_bytes().iter().map(|b| format!("{b:02X}")).collect();
        assert_eq!(fingerprint, frozen.fingerprint, "{}", frozen.name);
    }
}

#[test]
fn a_curve25519_key_from_the_previous_library_still_reads_and_vouches() {
    assert_still_reads_and_vouches(&CURVE);
}

#[test]
fn an_rsa_key_from_the_previous_library_still_reads_and_vouches() {
    assert_still_reads_and_vouches(&RSA);
}

/// RSA encrypt, decrypt, sign and verify, all on the library now linked. The app
/// never makes an RSA key, so an import is the only way to one.
#[test]
fn an_imported_rsa_key_works_for_new_mail() {
    let (_d, rsa) = RSA.bound_ring();
    let (_d2, new, _) = new_ring();
    give_public_key(&rsa, RSA.fingerprint, &new);

    let message = new.encrypt_to(ACCOUNT, &[RSA.address()], BODY).unwrap();
    assert_eq!(rsa.decrypt_message(message.as_bytes()).unwrap().as_slice(), BODY);

    let signature = rsa.sign_detached(ACCOUNT, BODY).unwrap();
    assert_known_good(new.verify_detached(BODY, signature.as_bytes()), RSA.fingerprint, &RSA.address());
    assert_eq!(new.verify_detached(&tampered(BODY), signature.as_bytes()), VerifyOutcome::Bad);
}

/// A user who updates and a correspondent who starts fresh, in both directions.
#[test]
fn an_old_key_and_a_new_key_exchange_mail() {
    let (_d, old) = CURVE.bound_ring();
    let (_d2, new, new_fingerprint) = new_ring();
    give_public_key(&old, CURVE.fingerprint, &new);
    give_public_key(&new, &new_fingerprint, &old);

    assert_mail_crosses(&old, CURVE.fingerprint, &CURVE.address(), &new, NEW_ADDRESS);
    assert_mail_crosses(&new, &new_fingerprint, NEW_ADDRESS, &old, &CURVE.address());
}

/// A newer library may refuse a key an older one took: pgp 0.23 no longer reads
/// an RSA private key whose primes differ in length, which 0.20 imported and
/// stored. That may cost the user this one key, never the mail and the
/// signatures of all the others.
#[test]
fn a_stored_key_the_library_cannot_read_leaves_the_others_working() {
    let (dir, ring) = keyring();
    ring.import(&CURVE.material()).unwrap();

    // The RSA key cut short stands in for one the linked library refuses.
    let cut = &RSA.material()[..200];
    assert!(SignedSecretKey::from_bytes(cut).is_err(), "the entry has to be unreadable");
    let keys = MailKeys::derive(Key::from_bytes([20; 32]));
    let plain = keyring_plaintext(dir.path(), &keys).unwrap().unwrap();
    let mut file: serde_json::Value = serde_json::from_slice(&plain).unwrap();
    file["entries"].as_array_mut().unwrap().insert(
        0,
        serde_json::json!({
            "fingerprint": RSA.fingerprint,
            "identities": ["Legacy Rsa <rsa@example.org>"],
            "secret": true,
            "algorithm": RSA.algorithm,
            "material": base64::engine::general_purpose::STANDARD.encode(cut),
        }),
    );
    write_keyring_plaintext(dir.path(), &keys, &serde_json::to_vec(&file).unwrap()).unwrap();
    assert_eq!(ring.list().unwrap().len(), 2, "still listed, so it can be deleted");

    assert_eq!(ring.decrypt_message(CURVE.file("message.asc").as_bytes()).unwrap().as_slice(), BODY);
    let signature = CURVE.file("signature.asc");
    assert_known_good(ring.verify_detached(BODY, signature.as_bytes()), CURVE.fingerprint, &CURVE.address());
    assert_eq!(ring.verify_detached(&tampered(BODY), signature.as_bytes()), VerifyOutcome::Bad);

    // What needs the unreadable key stays closed.
    let refused = ring.decrypt_message(RSA.file("message.asc").as_bytes()).map(|plain| plain.len());
    assert_eq!(refused, Err(DecryptError::Failed));
    let unsure = ring.verify_detached(BODY, RSA.file("signature.asc").as_bytes());
    assert!(matches!(unsure, VerifyOutcome::NoKey { .. }), "{unsure:?}");
}
