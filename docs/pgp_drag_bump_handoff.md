# pgp 0.23 and upstream drag 2.2.0 — handoff

Spec: docs/pgp_drag_bump_plan.md. BASE: the develop commit that added this
file. Nothing was run live.

## T — compatibility tests

Branch `pgp-drag-tests`, one commit on `011cb62825b469009ec342da7c36d9102e1b33d8`.
No manifest, lock or production code changed.

- `src-tauri/tests/mail_pgp_compat.rs`: the plan's five tests, under the
  plan's names. `src-tauri/tests/it.rs` names the module.
- `src-tauri/tests/fixtures/mail/pgp_0_20/`: six text files made by pgp 0.20.0
  on 2026-12-22. Fingerprints: Curve25519
  `B998F2773AAD1DCE6B7D7C0679FF0BB561147233`, RSA-2048
  `D0A5BCE37E7021F708B70E7426E0876D6B476773`.

**For B**: the test file calls nothing of pgp that takes an RNG and asserts on
no import `notes`, so it should compile and pass on 0.23 unedited. A failure is
a finding (decisions 11 and 12). The cargo home and target directory of S0 are
seeded and warm; the lib test binary there is current for this branch.

Choices the plan left open:

- `BODY` holds an empty line, non-ASCII text, a `-- ` line and a line that ends
  in a space: the places where text-mode hashing can go wrong.
- "A keyring without the key" is tested twice, empty and holding another key.
  Verifying there must answer `NoKey`.
- Both messages are also encrypted to the sending keyring's own key, as
  `encrypt_to` always does. That sender key was not kept.

Gates (old lock, once after the last edit):

- `scripts/gates-job.sh start --base <BASE>`: all selected gates passed
  (brand, size budget, whitespace, the three clippy commands, `cargo test` for
  `tabtivity` and `app-serverd`, the daemon's test build). Its diff selects
  neither the frontend gates nor the other crates' tests; those did not run.
- `cargo test -p tabtivity --test it mail_pgp_compat::`: 5 passed.
- `cargo test -p tabtivity -p app-serverd`: lib 7660 passed (23 ignored), `it`
  149, `projects_commands` 47, `server_secrets` 1; 0 failed.
- `cargo test -p tabtivity --no-default-features --lib --test server_secrets`:
  7443 passed (20 ignored) + 1; 0 failed.
- `scripts/privacy-check.sh` on the staged index and on `<BASE> HEAD`: clean.
- Linux only; Windows and macOS are left to CI. gitleaks is not installed here.

The generator, for review. It stood at the end of the `tests` module of
`src-tauri/src/services/mail/mail_pgp.rs`, ran once with
`cargo test -p tabtivity --lib -- --ignored --nocapture write_the_pgp_0_20_fixture`
and was deleted before the commit:

```rust
/// TEMPORARY: writes `tests/fixtures/mail/pgp_0_20/` with the linked pgp
/// 0.20.0. Deleted again before the commit.
#[test]
#[ignore]
fn write_the_pgp_0_20_fixture() {
    const BODY: &[u8] = b"Content-Type: text/plain; charset=utf-8\r\n\r\nGr\xc3\xbc\xc3\x9fe from the previous library.\r\n\r\n-- \r\nA line that ends in a space \r\n";

    fn rsa_subkey(sign: bool) -> pgp::composed::SubkeyParams {
        let mut sub = SubkeyParamsBuilder::default();
        sub.key_type(KeyType::Rsa(2048))
            .can_sign(sign)
            .can_encrypt(if sign { EncryptionCaps::None } else { EncryptionCaps::All })
            .can_authenticate(false);
        sub.build().unwrap()
    }

    let dir = ["tests", "fixtures", "mail", "pgp_0_20"]
        .iter()
        .fold(PathBuf::from(env!("CARGO_MANIFEST_DIR")), |p, c| p.join(c));
    std::fs::create_dir_all(&dir).unwrap();

    let (_d, curve) = keyring();
    curve.generate("Legacy Curve", "curve@example.org", "acct").unwrap();

    let mut params = SecretKeyParamsBuilder::default();
    params
        .key_type(KeyType::Rsa(2048))
        .can_certify(true)
        .can_sign(false)
        .can_encrypt(EncryptionCaps::None)
        .primary_user_id("Legacy Rsa <rsa@example.org>".to_string())
        .subkeys(vec![rsa_subkey(true), rsa_subkey(false)]);
    let key = params.build().unwrap().generate(rand::rngs::OsRng).unwrap();
    let (_d2, rsa) = keyring();
    let fp = import_secret(&rsa, &key).fingerprint;
    let own = vec!["rsa@example.org".to_string()];
    rsa.bind_account(&fp, "acct", true, "rsa@example.org", &own, true).unwrap();

    let (_d3, sender) = keyring();
    sender.generate("Sender", "sender@example.org", "acct").unwrap();

    for (name, ring) in [("curve", &curve), ("rsa", &rsa)] {
        let entry = ring.read().unwrap().entries.remove(0);
        println!("{name} {}", entry.fingerprint);
        sender.import(ring.export_public(&entry.fingerprint).unwrap().as_bytes()).unwrap();
        let to = vec![format!("{name}@example.org")];
        let message = sender.encrypt_to("acct", &to, BODY).unwrap();
        let signature = ring.sign_detached("acct", BODY).unwrap();
        std::fs::write(dir.join(format!("{name}_secret.b64")), entry.material + "\n").unwrap();
        std::fs::write(dir.join(format!("{name}_message.asc")), message).unwrap();
        std::fs::write(dir.join(format!("{name}_signature.asc")), signature).unwrap();
    }
}
```

Flagged for user: nothing.

## B — the bump

(not started)

## D — docs, CI metadata, frontend

(not started)

## R1 — review of the port and the lock

(not started)

## R2 — review of the whole range

(not started)
