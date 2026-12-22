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

Branch `pgp-drag-bump` on T's `5e083f6db`: `2b01f0552` (B1, drag) and the
commit that holds this section (B2, pgp). T's five tests pass unedited.

Lock, moved by manifest edit and `cargo metadata` only:

- B1: 833 packages; only `drag` and `tauri-plugin-drag` moved, to 2.2.0.
- B2: 867 packages, 44 removed, 78 added, all from crates.io. `rsa` 0.10.0 and
  `curve25519-dalek` 5.1.0 only. `crypto-bigint` 0.5.5 comes only from our own
  `p256` 0.13.2.
- Edges of kept packages changed only where the old or new pgp set features:
  `aead` (both), `block-buffer` 0.12, `digest` 0.11, `elliptic-curve` 0.13,
  `ff` 0.13, `hybrid-array`, `lazy_static`, `num-traits`, `sec1` 0.7,
  `universal-hash` 0.6.

Choices the plan left open, and deviations:

- **`argon2` now names its `zeroize` feature.** pgp 0.20 switched it on for our
  0.5 line; pgp 0.23 uses 0.6, so our passphrase derivation would have stopped
  wiping its hash buffers without a word. The comment's "0.6 is an rc" went:
  the lock resolves a stable 0.6.0.
- `mail_pgp.rs` and `apps.rs` sit at their size budget, so a few of the lines
  the port touched are written on one line. No test was dropped.
- The plan's `rg 'patches|gdkx11'` check cannot be empty: `wry` and `tao`
  use `gdkx11`, as before.
- `scripts/size-budget.mjs:44` still excludes `src-tauri/patches/`, and
  `SizeBudget.test.ts` tests that. Harmless, in no agent's row, left.

Gates, once after the last code edit:

- `scripts/gates-job.sh start --base <BASE>`: all selected gates passed (brand,
  size, whitespace, the three clippy commands on all four crates, both test
  commands). Frontend gates: not selected, not run.
- `cargo test --workspace`: core 130, gateway 136, lib 7661 (23 ignored), `it`
  149, `projects_commands` 47, `server_secrets` 1; 0 failed.
- The daemon's build: 7444 passed (20 ignored) + 1; 0 failed.
- `mail_pgp_compat::` 5 passed; `cargo test --lib mail_pgp` 68 passed.
- `ci-local.sh`: Windows check and macOS check passed. **`windows-clippy`
  fails** on an unused test import in `services/remote/ssh_exec.rs:70`
  (`pick_control_dir` and two more, used only by a non-Windows test). Not from
  this branch: the file is as in BASE. The same command with
  `-A unused_imports` added passes.
- `cargo audit --ignore RUSTSEC-2026-0387`, fresh database: exit 0, 16 allowed
  warnings (unmaintained or yanked). Without the ignore that is the one
  vulnerability.
- `cargo metadata --locked` and `scripts/privacy-check.sh <BASE> HEAD`: clean.
- `cargo-deny` and gitleaks are not installed here: not run. Nothing was built
  or run on Windows or macOS.

Flagged for user: the `windows-clippy` finding above needs a one-line fix in
`ssh_exec.rs` (gate the import with `not(windows)`), outside this plan.

## D — docs, CI metadata, frontend

Done on branch `pgp-drag-docs`, one commit on `011cb6282` (its sha is not
written here: a commit cannot name itself). It describes the state after B, so
it lands after B: alone, `security.yml` would fail on the two advisories whose
ignores it drops.

Choices beyond the plan's wording:
- `docs/threat_model.md`: the 2026-12-22 entry written by the last recheck said
  the RSA leak is accepted and the import warns. That sentence is replaced by
  the new state instead of adding a second entry that contradicts it. The older
  "`cargo audit` ignores RUSTSEC-2023-0071" line now says until when.
- The `MailKeysDialog` case was run once against the old dialog and `en.ts`: it
  fails there, so it does catch the note.
- The checklist's `drag` row also said `tauri-runtime-wry` is no longer patched.
  That went with the row; `todo/group-i-runtime.md` and the threat model say it.

Gates (`gates-job.sh start --base 011cb6282`, exit 0): brand, size budget,
whitespace, `npm run lint`, `npm run build`, vitest on the changed files. Then a
full `npm test`: 1549 of 1549 tracked test files, 16722 tests passed, 0 failed.
No cargo was run. YAML of both CI files parses; the workflow itself did not run.

Flagged for user or a later change:
- `scripts/size-budget.mjs` still excludes `src-tauri/patches/` ("Vendored
  code"). Harmless once the directory is gone, and in no agent's row.
- `todo/group-o-security.md` still proposes a CI check "where RUSTSEC-2026-0620
  is ignored"; that ignore is gone, so the clause has no subject any more.

## R1 — review of the port and the lock

Branch `pgp-drag-r1` on `81a1c99ef`. One bug found and fixed (`98303547c`);
nothing else in the range had to change.

- **Fixed: one unreadable stored key locked all encrypted mail.** 0.23 refuses
  some keys 0.20 imported and stored. Shown with a real key: an RSA private key
  with 1200- and 848-bit primes parses and passes `verify_bindings` on 0.20,
  and is `InvalidPrime` on 0.23. By source, the same holds for a DSA key with a
  short `q` or a bad `g`, and a v4 key with a non-v4 subkey. `secret_keys` and
  `candidates_with_standing` gave up on the first such entry: every message
  answered `Locked` and every signature `keyring-unreadable`. Both now pass it
  over. Test: `a_stored_key_the_library_cannot_read_leaves_the_others_working`
  in `mail_pgp_compat.rs` (fails without the fix; T's five are unedited).
- **RNG**: all production calls use `os_rng()`; `UnwrapErr` panics on failure;
  pgp 0.23 itself takes no other source.
- **Single decrypt failure**: holds. `rsa` 0.10 answers bad padding with
  synthetic plaintext; 600 messages to a hidden recipient, read with the wrong
  RSA key, were all refused, and all opened with the right one.
- **`argon2`/`zeroize`**: right. `cargo tree` features of both locks on three
  targets, with and without `desktop`: of the crates we name, `argon2` and
  `sha2` lost only `std`/`oid`, `sha1` 0.10 `oid`/`compress`; no other loss.
- **Lock**: 867 packages, all 863 external ones from crates.io, and each
  checksum equals the cached crate's hash. Pre-releases: only the plan's three.
- **Compatibility tests**: not vacuous (exact plaintext, exact signer, tampered
  body, rings without the key). Fixtures: two throwaway `example.org` keys.

Stricter on import than the plan lists: a *secret* key whose signing subkey
lacks a valid back-signature is refused now, as public ones already were.

Gates on the fix (`gates-job.sh start --base pgp-drag-land`): all selected
passed. `--lib mail_`: 460 passed.

Flagged for user:
- pgp builds `rsa` without its `getrandom` feature, so RSA decryption runs
  constant-time but without blinding (0.9 had none either). Naming `rsa` with
  that feature would add it.
- The key list shows an unreadable key like any other. A note would need a new
  field and string.

## R2 — review of the whole range

Branch `pgp-drag-r2` on `81a1c99ef`. Verdict: safe to push. No code fault
found; two text faults and one stale to-do clause, fixed:

- `e3be485a9`: the live-check row `mail.keys.trust` in `src/lib/untested.ts`
  still told the tester to expect the RSA timing warning. It now asks for the
  opposite. `todo/group-o-security.md` lost its clause on RUSTSEC-2026-0620.
- `df36ab10b`: the reason for the last audit ignore in `security.yml`
  named phone pairing and server secrets only; our `p256` also does web push
  and the pairing with a server.

Checked beyond the gates: no other text claims the old state (outside frozen
history); the removed i18n key is gone from all five dictionaries and has no
user left; both CI files parse, and Dependabot still holds `tauri-*` and `rand`;
`crypto-bigint` 0.5.5 comes only from our `p256`; the drag 2.2.0 source has the
three fixes the comments name; no reviewed CodeQL entry names a changed file.

Gates on `e3be485a9`, after the last code edit (`df36ab10b` and this
section change a YAML comment and a document only):

- `scripts/gates-job.sh start --base <BASE>`: all 11 selected gates passed
  (brand, size, whitespace, lint, build, vitest, three clippy, both cargo test).
- `npm test`: 1549 files, 16722 tests passed, 0 failed.
- `cargo test`, the four crates: core 130, gateway 136, lib 7661 (23 ignored),
  `it` 149, `projects_commands` 47, `server_secrets` 1. The daemon's build: 7444
  (20 ignored) + 1. 0 failed.
- `cargo audit --ignore RUSTSEC-2026-0387`: exit 0, 16 allowed warnings.
- CI's own pinned binaries, which no agent had run: cargo-deny 0.20.2 (`bans
  licenses sources`) ok; gitleaks 8.30.1 on the range, no leaks.
- `scripts/privacy-check.sh <BASE> HEAD`: clean.
- Not run: anything on Windows or macOS, gitleaks over the whole history, the
  app itself.

Flagged for user:
- The known `ssh_exec.rs:70` clippy fault does not turn CI red: the Windows
  clippy step is `continue-on-error`.
- Three reviewed CodeQL entries (`tmux_local.rs`, `host_bound_tests.rs` twice)
  have expired. Those files are as in BASE; the alerts can show again.
