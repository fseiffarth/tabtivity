# pgp 0.23 and upstream drag 2.2.0 — plan

**Status: landed on develop 2026-12-22, not live-tested** (plan of 2026-12-20,
written against develop `bdcc8da5d`). The user's checks are at the end. Results go to
`docs/pgp_drag_bump_handoff.md`. Line numbers below are for `bdcc8da5d`; if a
file moved, find the quoted text.

The user answered both blocking questions on 2026-12-20: land pgp 0.23 now, and accept its pre-release pins (see "Blocking questions for the user"). The user gave the go on 2026-12-22.

## Why

- **`pgp` 0.20 → 0.23** closes the repo's one open Dependabot alert (#14,
  `rsa` < 0.10, RUSTSEC-2023-0071 / GHSA-c38w-74pg-36hr, the Marvin timing
  attack). pgp 0.23.0 is the first release on `rsa` 0.10, which the advisory
  now lists as patched (`patched = [">= 0.10.0"]`, fetched 2026-12-20). It
  also moves to `curve25519-dalek` 5.1, which clears RUSTSEC-2026-0620. Two of
  `security.yml`'s three `cargo audit` ignores go away.
- **The vendored `drag`** (`src-tauri/patches/drag`, root `[patch.crates-io]`)
  existed only until drag 2.2.0 was published. drag 2.2.0 and
  tauri-plugin-drag 2.2.0 are on crates.io since 2026-12-15. After this no
  crate is vendored.

## Measured surface (research, 2026-12-20)

Done in a scratch copy of the manifests and in a scratch probe crate outside
the repo; no build ran in the repo. The probe holds the pgp-calling code of
`mail_pgp.rs` copied by line range (key generation, import parsing, sign,
verify, encrypt, decrypt, the window helpers, the test helpers), compiled
once against pgp 0.20.0 and once against 0.23.0.

| What | Result |
|---|---|
| drag 2.2.0 vs our patch | Carries every `TABTIVITY PATCH` line (gtk 0.19, `gdk`/`glib` through gtk's re-exports, no `gdk`/`gdkx11` dependency). Also new upstream work, see "Known behaviour changes" |
| tauri-plugin-drag 2.2.0 vs 2.1.1 | `permissions/` identical; `plugin:drag\|start_drag` and its arguments identical; only cfg lines for the BSDs and the bundled `api-iife.js` (unused: `withGlobalTauri` is off) differ |
| `@crabnebula/tauri-plugin-drag` (npm) | Latest is 2.1.0 (2025-02-24); no 2.2.0 exists. Nothing to move |
| Lock after the drag step | 833 packages, as before: `drag` 2.1.1 (path) → 2.2.0 (`176aaa86…`), `tauri-plugin-drag` 2.1.1 → 2.2.0 (`4b19384f…`), nothing else |
| Lock after the pgp step | 867 packages: 44 removed, 78 added; `pgp` 0.23.0 (`6007320c…`) |
| pgp 0.23 with `default-features = false` | Resolves and compiles; `bzip2` is still the only default feature. Also resolves for `--no-default-features` of our crate (pgp is not behind `desktop`) |
| MSRV | pgp 0.23 and `aes` 0.9 ask for 1.89, the rest ≤ 1.87; `rust-toolchain.toml` pins 1.99.0 |
| Licences of the 78 new packages | All covered by `deny.toml`'s allowlist (MIT, Apache-2.0, BSD-3-Clause and choices of those); every source is crates.io |
| Breaking API changes that hit our code | Two kinds, 11 lines (list under B2). With those the probe compiles with 0 warnings |
| A key, a ciphertext and a signature made by pgp 0.20 | Read by 0.23: the stored key parses, re-serialises byte-for-byte, keeps its fingerprint and passes `verify_bindings`; a Curve25519 and an RSA-2048 message decrypt (the RSA one through `rsa` 0.10); the signature verifies and a tampered body does not |
| `cargo audit` on the new lock, fresh advisory DB | Only RUSTSEC-2026-0387 (`crypto-bigint` 0.5.5) is left |
| Not done | No build, test or clippy of the workspace; no Windows or macOS check; nothing live |

Versions the lock resolves to:

| Crate | Now | After |
|---|---|---|
| pgp | 0.20.0 | 0.23.0 |
| rsa | 0.9.10 | 0.10.0 |
| curve25519-dalek / ed25519-dalek / x25519-dalek | 4.1.3 / 2.2.0 / 2.0.1 | 5.1.0 / 3.0.0 / 3.0.0 |
| crypto-bigint | 0.5.5 | 0.5.5 (our `p256` 0.13 only) + 0.7.12 (pgp) |
| elliptic-curve / p256 | 0.13.8 / 0.13.2 | both kept, plus 0.14.3 / 0.14.0 for pgp |
| argon2 | 0.5.3 | 0.5.3 (ours) + 0.6.0 (pgp) |
| rand | 0.8.6, 0.9.5 | 0.8.6, 0.9.5, 0.10.5 |
| sha1-checked | 0.10.0 | 0.11.0-rc.0 (pre-release, pinned `=` by pgp) |
| cx448 | 0.1.1 | gone; `ed448-goldilocks` 0.14.0-pre.15 and `x448` 0.14.0-pre.12 (pre-release, pinned `=` by pgp) |
| drag / tauri-plugin-drag | 2.1.1 vendored / 2.1.1 | 2.2.0 / 2.2.0, crates.io |

## Fixed decisions

These are settled. Implementers and reviewers do not reopen them; doubts go
under "Flagged for user" in the handoff.

1. **Targets**: `tauri-plugin-drag` 2.2.0 with `drag` 2.2.0 from crates.io,
   and `pgp` 0.23.0 with `default-features = false`. Nothing else is bumped.
   Our own `p256` 0.13, `rand` 0.8, `argon2` 0.5, `sha2`, `hmac`, `hkdf` and
   `aes-gcm` stay where they are; moving them is a separate change (Flagged 3).
2. **The lockfile is moved by a manifest edit and a plain re-resolve, never by
   `cargo update`.** Edit the version requirement, then run
   `cargo metadata --format-version 1 >/dev/null`. On cargo 1.99 any
   `cargo update -p …` in this workspace, even one that changes nothing,
   re-points `windows-sys`, `windows-core`, `hashbrown` and `foldhash` edges of
   about 17 unrelated crates (arboard, rustix, tempfile, zip, …), differently
   on each run; only the Windows build would see it. The plain re-resolve
   changes exactly the packages named in this plan.
3. **One agent (B) owns `Cargo.toml`, `src-tauri/Cargo.toml` and
   `Cargo.lock`.** No other agent edits a manifest or the lock.
4. **The vendored drag is deleted, not kept as a fallback**: the directory,
   the whole `[patch.crates-io]` section with both comment blocks above it,
   and `exclude = ["src-tauri/patches"]`. `tauri-plugin-drag`'s requirement
   becomes `"2.2"`: 2.1.x cannot share a graph with gtk 0.19 without the patch.
5. **The JS half does not move.** `package.json` keeps
   `@crabnebula/tauri-plugin-drag` `^2.1.0`; `package-lock.json` and
   `node_modules` are untouched. tauri-cli's crate/npm minor check
   (`check_mismatched_packages`) pairs only its own known plugins with
   `@tauri-apps/plugin-*`, so a 2.2 crate beside a 2.1 npm package passes.
6. **Linux keeps its own GTK drag** (`start_file_drag`,
   `src-tauri/src/commands/apps.rs`). drag 2.2.0 fixes the two faults that
   function was written around, but switching Linux back to the plugin is a
   behaviour change that needs its own live check (Flagged 4). Only the
   comments that state those faults as present are reworded.
7. **rPGP's RNG**: one renamed dependency,
   `rand010 = { package = "rand", version = "0.10", default-features = false, features = ["sys_rng"] }`
   (adds no package to the lock), and one helper in `mail_pgp.rs` that every
   call site borrows:
   `fn os_rng() -> impl rand010::CryptoRng { rand010::rand_core::UnwrapErr(rand010::rngs::SysRng) }`.
   That is the operating system's source directly, panicking if it fails, as
   `rand::rngs::OsRng` of 0.8 did. No thread-local generator. `rand = "0.8"`
   stays for `p256` 0.13 and the server secrets.
8. **Advisory ignores**: `security.yml` drops RUSTSEC-2023-0071 and
   RUSTSEC-2026-0620. RUSTSEC-2026-0387 stays with a new reason: after the
   bump only our own `p256` 0.13 brings `crypto-bigint` 0.5.5. `deny.toml`
   holds no advisory list and does not change.
9. **The RSA import warning is removed everywhere**: the constant
   `NOTE_IMPORTED_RSA_SECRET`, `has_rsa_secret`, the dialog's token row, the
   string `mail.keys.noteImportedRsaSecret` in all five dictionaries, its
   vitest case, the help sentence and the docs. Reason: the sentence tells the
   user that reading mail with an RSA key "has a known timing weakness", which
   is no longer true on `rsa` 0.10, and the code and `docs/context/
   mail_encryption.md` both already say "drop it once `pgp` is on `rsa` 0.10".
   A reworded note would warn about nothing. The dialog already drops tokens
   it does not know (`MailKeysDialog.tsx:68-69`), so a not-yet-relaunched
   backend that still sends `imported-rsa-secret` shows nothing.
10. **No change to what the app produces or accepts on purpose.** Keys made
    here stay v4 Curve25519 (Ed25519Legacy primary and signing subkey,
    ECDH Curve25519Legacy encryption subkey); RSA stays importable and is
    never generated; messages stay SEIPD v1 AES-256; signatures stay text
    signatures with SHA-256. No new pgp feature is switched on (`bzip2`,
    `pqc`, `draft-wussler-openpgp-forwarding`).
11. **The stored keyring must keep working, and a frozen fixture proves it.**
    Agent T writes the compatibility tests on pgp 0.20, before the bump.
    Agent B may not edit `src-tauri/tests/mail_pgp_compat.rs` or its fixtures.
    If one of those tests fails on 0.23, B stops at the last green commit and
    flags it. No migration code is written without the user.
12. **Existing tests keep their assertions.** B changes a test only where the
    API forces it (the lines listed under B2) and for decision 9. An existing
    assertion that fails on 0.23 is a finding for the handoff, not a line to
    relax.
13. **Nothing is pushed** by an agent. The main session lands; pushing is the
    user's call.

## Steps

### S0 — before any agent starts (main session)

1. Get the user's answers to the two blocking questions.
2. Commit this plan and a handoff skeleton to develop, so a worktree reset to
   develop holds both. Skeleton of `docs/pgp_drag_bump_handoff.md`: a title, the
   line `Spec: docs/pgp_drag_bump_plan.md. BASE: develop <sha>. Nothing was run
   live.`, then three sections `## T — compatibility tests`, `## B — the bump`,
   `## D — docs, CI metadata, frontend`, each holding the one line
   `(not started)` and separated by a blank line. Each agent replaces only its
   own `(not started)` line, so the three branches merge without a conflict.
3. Note that develop sha as BASE and give it to every agent.

Environment for every cargo run of T and B (`<repo>` is the main checkout,
`$(git rev-parse --path-format=absolute --git-common-dir)/..` from a worktree):

```
export PATH="$HOME/.cargo/bin:$PATH"
export CARGO_HOME=<repo>/.claude/worktrees/cargo-home-pgp-drag
export CARGO_TARGET_DIR=<repo>/.claude/worktrees/target-pgp-drag
export CARGO_INCREMENTAL=0
```

T seeds the cargo home once (`mkdir -p $CARGO_HOME/registry && cp -a
~/.cargo/registry/{cache,index} $CARGO_HOME/registry/`); `~/.cargo/registry`
is read-only inside the fence. T and B share the target directory and never
run at the same time, so B rebuilds only the pgp subtree and our own crates.
Long cargo runs go through `scripts/gates-job.sh` or a background shell (a
fresh target takes over ten minutes), with the exports above in the same
command. Neither directory is ever committed (`.claude/worktrees/` is
ignored).

### T — compatibility tests on the old library (agent T, one commit)

Branch `pgp-drag-tests` from BASE. No manifest, lock or production code
changes.

1. **Make the fixture with pgp 0.20**, through a temporary `#[ignore]` test in
   the `tests` module of `src-tauri/src/services/mail/mail_pgp.rs` that is
   deleted again before the commit (paste its source into the handoff, so the
   fixture's origin can be reviewed). It writes into
   `src-tauri/tests/fixtures/mail/pgp_0_20/`:

   | File | Content |
   |---|---|
   | `curve_secret.b64` | the `material` string of a key made by `PgpKeyring::generate` for `Legacy Curve <curve@example.org>`, exactly as the keyring entry holds it (base64 of `SignedSecretKey::to_bytes()`) |
   | `curve_message.asc` | `encrypt_to` output from a second keyring to that address |
   | `curve_signature.asc` | `sign_detached` output of that key over `BODY` |
   | `rsa_secret.b64` | the same for an all-RSA-2048 key (`KeyType::Rsa(2048)` certify-only primary, one signing subkey, one encryption subkey; user id `Legacy Rsa <rsa@example.org>`), imported into a keyring and read back from its entry |
   | `rsa_message.asc`, `rsa_signature.asc` | as above, to and by the RSA key (bind it with the import acknowledgement to sign) |

   `BODY` is a byte-string constant in the test file, with CRLF line ends
   (`.gitattributes` turns checked-in text to LF, and a text signature is over
   CRLF). Both fingerprints are constants in the test file too. The keys are
   throwaway test keys and the header comment says so.
   **Never commit an armored private key**: `scripts/privacy-check.sh` flags
   `BEGIN … PRIVATE KEY`. The `.b64` form is what the keyring stores anyway.
   If the privacy scan flags a random run of base64, make new keys; do not add
   an ignore.
2. **`src-tauri/tests/mail_pgp_compat.rs`**, added as `mod mail_pgp_compat;`
   to `src-tauri/tests/it.rs:17-27` (the list is alphabetical;
   `every_test_file_is_built` fails without the row). Model the keyring helper
   on `tests/mail_hostile_crypto.rs:28-33`. Fixture files are read at run time
   from `Path::new(env!("CARGO_MANIFEST_DIR"))` joined one component at a time;
   `.trim()` the base64. The file uses our public API
   (`PgpKeyring::{open, import, get, list, generate, export_public,
   bind_account, encrypt_to, decrypt_message, sign_detached,
   verify_detached}`) and, from the pgp crate, only
   `SignedSecretKey::from_bytes`, `to_bytes` and `fingerprint` (traits
   `pgp::composed::Deserializable`, `pgp::ser::Serialize`,
   `pgp::types::KeyDetails`), which are the same in 0.20 and 0.23. **No pgp
   call that takes an RNG**, so the file compiles unchanged on both versions.
   No binary file is added, so `scripts/privacy-reviewed-binaries.txt` does
   not change. Tests (names may differ):
   - `stored_key_material_reads_back_byte_for_byte`: both `.b64` files parse,
     re-serialise to the same bytes and give the recorded fingerprints.
   - `a_curve25519_key_from_the_previous_library_still_reads_and_vouches`:
     import the stored key; `get` shows the recorded fingerprint, not revoked,
     not expired; `curve_message.asc` decrypts to `BODY`;
     `curve_signature.asc` verifies as `Good` with `SignerTrust::Known`; a
     body with one byte changed is `Bad`; a keyring without the key gets
     `DecryptError::NoKey` or `Failed`, never the plaintext.
   - `an_rsa_key_from_the_previous_library_still_reads_and_vouches`: the same
     for the RSA files; the key lists as algorithm `RSA`.
   - `an_imported_rsa_key_works_for_new_mail`: a second keyring generates its
     own key, imports the RSA key's public half (`export_public`), encrypts to
     `rsa@example.org`; the RSA keyring decrypts it. The RSA keyring binds the
     key (acknowledged) and signs; the second keyring verifies `Good`. This is
     RSA encrypt, decrypt, sign and verify on whichever library is linked.
   - `an_old_key_and_a_new_key_exchange_mail`: the stored Curve25519 key and a
     key generated now, both directions, encrypt and sign.
   Do not assert on the `notes` of an import here: decision 9 changes them.
3. Gates on the old lock: `scripts/gates-job.sh start --base <BASE>`, then
   `wait`. Report the count of `cargo test -p tabtivity --test it
   mail_pgp_compat::`. `scripts/privacy-check.sh` on the staged index before
   committing.

### B1 — drag from crates.io (agent B, first commit)

After the reset to develop, branch `pgp-drag-bump` from T's tip
(`git checkout -B pgp-drag-bump pgp-drag-tests`, once
`git merge-base pgp-drag-tests develop` is BASE). Neither commit needs a
`CI-Only` trailer: both compile on every OS.

1. Root `Cargo.toml`: delete line 3 (`exclude`) and lines 6–16 (the
   `tauri-runtime-wry` note, `[patch.crates-io]`, its comment, the `drag`
   line). `[profile.dev]` and its comment stay.
2. `git rm -r src-tauri/patches` (it holds only `drag`).
3. `src-tauri/Cargo.toml:126`: `version = "2"` → `"2.2"`. Lines 121–125:
   reword "its GTK backend hands external targets an empty payload" to say
   the export on Linux is our own GTK drag and why it stays (decision 6),
   without stating a fault 2.2.0 no longer has.
4. `cargo metadata --format-version 1 >/dev/null` (decision 2). Check: the
   lock diff is the `drag` block (now with `source` and `checksum`, no
   `gdk`/`gdkx11`) and the `tauri-plugin-drag` block, nothing else; no
   `[[patch.unused]]`; 833 packages; `cargo metadata --locked` passes.
5. `src-tauri/src/commands/apps.rs:1243-1255` (doc comment of
   `start_file_drag`): the same rewording in the past tense for plugin 2.1;
   keep what our function does.
6. `cargo check -p tabtivity --all-targets`. If tauri-build rewrites
   `src-tauri/gen/schemas/*`, commit what it wrote (expected: no change, the
   plugin's permissions are identical).

### B2 — pgp 0.23 (agent B, second commit)

1. `src-tauri/Cargo.toml`:
   - 316: `pgp = { version = "0.23", default-features = false }`.
   - 300–315: keep the `bzip2` and `sequoia-openpgp` paragraphs. Replace the
     "KNOWN, ACCEPTED ADVISORY" paragraph: 0.23 is the floor, the first
     release on `rsa` 0.10 (RUSTSEC-2023-0071) and `curve25519-dalek` 5.1
     (RUSTSEC-2026-0620); below it both `cargo audit` findings come back.
     Generated keys are Curve25519 only; say that without calling it a
     mitigation.
   - 317–322 (`rand`): 0.8 is the line our `p256` 0.13 calls need
     (`rand_core` 0.6). Add `rand010` below it (decision 7) with a comment:
     rPGP 0.23 takes `&mut impl CryptoRng` of `rand_core` 0.10.
   - 292–296 (`argon2`): drop "it is the version `pgp` resolves too, so this
     adds no second copy"; pgp now resolves 0.6 beside ours.
2. `cargo metadata --format-version 1 >/dev/null`. Check against the tables
   above: 867 packages; `rsa` 0.10.0 only; `curve25519-dalek` 5.1.0 only;
   `cargo tree -i crypto-bigint@0.5.5` leads only to our `p256` 0.13; no edge
   change on a crate outside the pgp subtree other than a version suffix that
   became necessary (`hmac` → `hmac 0.12.1` and the like).
3. `src-tauri/src/services/mail/mail_pgp.rs`, the API port. These are all the
   breaking changes of 0.21, 0.22 and 0.23 that reach our code:

   | Change (changelog) | Lines | Edit |
   |---|---|---|
   | RNG is borrowed, `&mut R` with `R: CryptoRng` of `rand_core` 0.10, where 0.20 took an owned rand 0.8 RNG | production: 905 (`sign_text_data`), 954 (`seipd_v1`), 968 (`encrypt_to_key`), 975 (`to_armored_string`), 1942 (`generate`); tests: 2171, 2394 (`generate`), 3214, 3275 (`SignatureConfig::from_key`) | `rand::rngs::OsRng` → `&mut os_rng()` |
   | 0.22 "Separate type for expiration duration": `pgp::types::Duration` is gone; `Signature::key_expiration_time()` returns `Option<ExpirationDuration>`, whose `as_secs()` is `Option<u32>` (`None` = never) and whose `from_secs` takes `NonZero<u32>` | production: 1687–1688 (`expiry_after`); tests: 3145 (import), 3174 (`config_with`) | `fn expiry_after(created: u32, d: pgp::types::ExpirationDuration) -> Option<u32> { d.as_secs().map(\|secs\| created.saturating_add(secs)) }`; in the test helper `ExpirationDuration::from_secs(NonZero::new(days * DAY).unwrap())` |

   Everything else the module calls compiled unchanged in the probe
   (`Deserializable`, `from_reader_many`, `verify_bindings`, `Message`,
   `MessageBuilder`, `DetachedSignature`, `SignatureConfig::sign*`,
   `Subpacket::regular`, `Timestamp`, `Password`, the key builders).
4. Same file, decision 9 and the comments:
   - Module docs 3 and 10–26: "`pgp` 0.20" → 0.23; rewrite the section
     "Curve25519 by default, and why that is a security decision" for the
     present: generation offers no RSA option; an imported RSA private key is
     used by `decrypt_message` through `rsa` 0.10, where the Marvin timing
     leak is fixed; 0.23 is the floor.
   - 162–166 (doc of `notes`): drop the RSA token. Delete 181–184 (the
     constant), 417–419 (the push in `import`; `info` at 416 then needs no
     `mut`, which clippy would fail on), 1869–1873 (`has_rsa_secret`; `is_rsa`
     stays, `algorithm_label` uses it).
   - Test 2152–2184, `importing_an_rsa_private_key_says_so_…`: keep the key
     shape (Ed25519 primary, RSA-2048 encryption subkey, generated in the
     test, so RSA key generation on `rsa` 0.10 is exercised) and turn it into
     `an_imported_rsa_private_key_carries_no_note_and_decrypts`: the secret
     and the public import both answer with empty `notes`; another keyring
     encrypts to the key; it decrypts. The Curve25519 tail (2181–2183) goes
     with the note it compared against.
   - New test `the_last_key_expiration_subpacket_wins`: a self-certification
     with two `KeyExpirationTime` subpackets (10 days, then 5 days) expires
     after 5 (0.22 reads the last one; this pins what `window_of` relies on).
5. `src-tauri/src/services/mail/mail_crypto.rs:159-161` (doc of
   `DecryptError`): the single failure state stays and so does its reason.
   The parenthesis becomes "(RUSTSEC-2023-0071, fixed in `rsa` 0.10)".
6. `docs/help/mail-calendar.md:89-91`: delete the sentence "Importing an
   **RSA** private key shows a warning: … for new mail." Line 94 says the app
   supports "Curve25519 keys only, not RSA", which is wrong for import; reword
   to: keys made here are Curve25519, and an RSA key you import works too.
   (`docs/help/` is compiled into the binary, which is why B has it.) The
   front-matter keywords do not change.
7. `cargo test -p tabtivity --lib mail_pgp`, then
   `cargo test -p tabtivity --test it mail_`. T's tests pass unedited.

### D — docs, CI metadata, frontend (agent D, one commit, no cargo)

Branch `pgp-drag-docs` from BASE, parallel to T. `cp -al <repo>/node_modules
node_modules` in the worktree (hardlinks, never a symlink). D writes the
state after B; it lands after B.

Frontend (decision 9):
- `src/lib/i18n/en.ts:10375`, `de.ts:9940`, `es.ts:9934`, `fr.ts:9936`,
  `it.ts:9934`: delete `mail.keys.noteImportedRsaSecret`.
- `src/components/mail/MailKeysDialog.tsx:322`: delete the row.
- `src/types/mail.ts:224-227`: drop the RSA token from the doc of `notes`.
- `src/__tests__/mail/MailKeysDialog.test.tsx:97-106`: replace the case with
  one that imports a key whose answer still carries `imported-rsa-secret` (a
  backend not yet relaunched) and expects the key row and no "timing" text.
- `src/components/files/fileTreeDrag.ts:66-70` (comment): Linux uses our own
  GTK drag; say why it stays, without stating the 2.1 faults as present.

CI metadata:
- `.github/workflows/security.yml`: delete the bullets at 51–56
  (RUSTSEC-2023-0071) and 66–72 (RUSTSEC-2026-0620); rewrite 57–65: only our
  own `p256` 0.13 (phone pairing, server secrets) still pins `crypto-bigint`
  0.5 through `elliptic-curve` 0.13, pgp 0.23 is on 0.7; drop it with our own
  RustCrypto 0.14 bump. Line 74 becomes
  `cargo audit --ignore RUSTSEC-2026-0387`. Line 32: "as for `rsa`" → "as for
  `crypto-bigint`".
- `.github/dependabot.yml`: delete 14–16 (the `drag` paragraph) and 54 (the
  `drag` ignore); `tauri-plugin-drag` stays covered by `tauri-*`, and `drag`
  follows it. Rewrite 55–59: the 0.8 line serves our `p256` 0.13 calls; rPGP
  uses 0.10 through `rand010`; the ignore still stands, because a `rand` 0.9+
  proposal would break the 0.8 call sites.

Docs:
- `docs/third_party_update_checklist.md:5821` (§19): replace the `drag` row
  with `tauri-plugin-drag` / `drag`, floor 2.2 (the first on gtk 0.19); the
  npm half is `@crabnebula/tauri-plugin-drag` 2.1.0 and only invokes
  `plugin:drag|start_drag`; Linux does not call the plugin. Add a `pgp` row:
  floor 0.23 (first on `rsa` 0.10 and `curve25519-dalek` 5.1); it pins three
  pre-release RustCrypto crates with `=` (`sha1-checked`, `ed448-goldilocks`,
  `x448`); its RNG is `rand010`; on a bump read its changelog for breaking
  entries, move the lock by manifest edit (never `cargo update`, decision 2)
  and run `cargo test -p tabtivity --test it mail_pgp_compat::`.
- `docs/filemap_backend.md:27`: delete the `../patches/drag/` row.
- `docs/threat_model.md:505-508`: no crate is vendored; `drag` is upstream's
  2.2.0. Line 762 and the dated run after it: add one dated sentence
  (2026-12-20): pgp 0.23, `cargo audit` ignores only RUSTSEC-2026-0387, which
  now comes only from our own `p256` 0.13; Dependabot no longer ignores
  `drag`; pgp pins three pre-release crates.
- `docs/context/mail_encryption.md:163-176`: two paragraphs. Keys made here
  are Curve25519 only; an imported RSA private key is used for decryption
  through `rsa` 0.10; no warning. No history.
- `DOCUMENTATION.md:933-936` and `todo/group-j-mail.md:271-276`: the same
  facts in each place's own wording (find the lines with `rg -n`, do not read
  the files whole).
- `todo/group-i-runtime.md:94-102`: tick the "Drop the vendored `drag`" box
  and cut its text to what was done.
- Not edited: `docs/filemap_rationale/` (frozen), older plans and handoffs.

Gates: `scripts/gates-job.sh start --base <BASE>` selects the frontend lane
(`npm run lint`, `npm run build`, vitest) and the always-run checks.

### V — verification (each agent, once, after its last edit)

| Gate | T | B | D |
|---|---|---|---|
| `scripts/brand-check.sh`, `git diff --check` | yes | yes | yes |
| the three clippy commands of AGENTS.md | as the diff selects | all | |
| `cargo test --workspace` | as the diff selects | all | |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | yes | yes | |
| `npm run lint`, `npm run build`, `npm test` | | | yes |
| `scripts/privacy-check.sh <BASE> HEAD` | yes | yes | yes |

`gates-job.sh start --base <BASE>` picks these from the diff; do not start
gates by hand beside it. Report test counts (the logs are deleted on a pass,
so run the test commands once more for the numbers).

B also runs and reports:
- `scripts/ci-local.sh --from windows-clippy` (Windows clippy, Windows check,
  macOS check): drag 2.2.0 has new Windows code and pgp 0.23 brings 78 crates
  the local gates never compile for those targets.
- `cargo audit --ignore RUSTSEC-2026-0387` with a fresh advisory database
  (the scratch `CARGO_HOME` gets its own): exit 0.
- `cargo metadata --locked`; `rg -c '^name = ' Cargo.lock` (867);
  `rg -n 'patches|gdkx11' Cargo.lock Cargo.toml` (nothing).
- `cargo-deny` is not installed locally. Say so; `security.yml` runs it on
  push, and the licence row above is the local evidence.

### L — land (main session)

1. Order: T, then B (stacked on T), then D. Check develop is still BASE. If a
   version bump moved it, rebase; for a `Cargo.lock` conflict take develop's
   lock and repeat the two `cargo metadata` re-resolves, never merge the lock
   by hand. Before landing, `rg` develop for other sessions' edits to
   `mail_pgp.rs` and the five dictionaries.
2. Land as worktree branches land (`update-ref`, then per-path checkout in the
   main checkout, `git merge-file` for a path somebody has dirty). Remove the
   main checkout's `src-tauri/patches` if the directory is still there.
3. `git hook run post-commit` (an `update-ref` fires none), then
   `npm run backend:stale` and `scripts/package-dev-auto.sh --status`; report
   both. The window builds the commit outside the fence, which is also what
   puts the new crates into `~/.cargo/registry`: until that build has run,
   another session's cargo gate in the main checkout fails with "Read-only
   file system". Tell the other tabs.
4. Set this file's Status line and list the scratch directories for removal:
   `.claude/worktrees/cargo-home-pgp-drag`, `.claude/worktrees/target-pgp-drag`.
5. Before a push the user asks for: the branch's last ci-cd run must not be
   red, and `scripts/privacy-check.sh` must pass.

## Tests

Already there and real (the linked rPGP, no mocks), so they catch API misuse
after the port: `a_generated_key_is_curve25519_and_bound_to_its_account`,
`a_signature_round_trips_and_reports_the_signer`,
`a_message_encrypted_to_a_correspondent_round_trips_for_both_of_us`,
`signing_happens_inside_the_encryption`, the gap 76 and gap 88 groups (expiry,
revocation, subkeys) in `mail_pgp.rs`, and `tests/mail_hostile_crypto.rs`.

Added:

| Test | By | Catches |
|---|---|---|
| `tests/mail_pgp_compat.rs` (five tests, frozen pgp 0.20 fixture) | T | a keyring, a ciphertext or a signature written before the update that the new library cannot read; RSA decrypt, encrypt, sign and verify on `rsa` 0.10 |
| `an_imported_rsa_private_key_carries_no_note_and_decrypts` | B | RSA key generation and decryption on the new library; decision 9 |
| `the_last_key_expiration_subpacket_wins` | B | the 0.22 change to which expiry subpacket is read |
| `MailKeysDialog.test.tsx`: an old backend's RSA token shows nothing | D | a frontend that hot-reloaded ahead of the backend |

All Rust tests are cross-OS: paths joined per component, no absolute path, no
spawned program, CRLF kept in a constant.

## Organisation

Five Opus agents (user, 2026-12-22): the three implementers below, then two
independent reviewers after B and D (R1: the crypto port and the lock; R2: the
whole range). Reviewers fix confirmed bugs only.

Three Opus implementers, each in its own worktree that it resets to develop
(`git reset --hard develop`, then its branch). Small and coupled through the
lockfile, so the lock has one owner and the two cargo-heavy agents run one
after the other:

```
S0 (main) ──► T (cargo) ──► B (cargo) ──► L (main)
          └─► D (npm only, parallel to T and B) ──┘
```

At most one cargo-heavy agent runs at a time, plus D. The tests are written
by a different agent than the port on purpose: an agent that does both can
bend the test to the port.

### Agent steps

| Agent | Plan sections | Files | Depends on |
|---|---|---|---|
| T | T, V | `src-tauri/tests/mail_pgp_compat.rs` (new), `src-tauri/tests/it.rs`, `src-tauri/tests/fixtures/mail/pgp_0_20/*` (new), handoff `## T` | S0 |
| B | B1, B2, V | `Cargo.toml`, `Cargo.lock`, `src-tauri/Cargo.toml`, `src-tauri/patches/**` (deleted), `src-tauri/src/services/mail/mail_pgp.rs`, `mail_crypto.rs`, `src-tauri/src/commands/apps.rs` (comment), `docs/help/mail-calendar.md`, `src-tauri/gen/schemas/*` only if a build rewrites them, handoff `## B` | T's branch |
| D | D, V | `.github/workflows/security.yml`, `.github/dependabot.yml`, the five `src/lib/i18n/*.ts`, `src/components/mail/MailKeysDialog.tsx`, `src/__tests__/mail/MailKeysDialog.test.tsx`, `src/types/mail.ts`, `src/components/files/fileTreeDrag.ts` (comment), `docs/third_party_update_checklist.md`, `docs/filemap_backend.md`, `docs/threat_model.md`, `docs/context/mail_encryption.md`, `DOCUMENTATION.md`, `todo/group-i-runtime.md`, `todo/group-j-mail.md`, handoff `## D` | S0 (lands after B) |

Each implementer does only its row, runs its gates once after its last edit,
commits green on its branch and fills its handoff section: shas, choices,
gotchas, gate results with test counts, "Flagged for user". An agent low on
context stops at a green commit and writes the handoff; a fresh agent
continues in the same worktree. The main session does every merge into
develop.

## Known behaviour changes to watch

drag 2.2.0 (Windows and macOS use the plugin; Linux does not call it, but it
stays registered and `drag:default` stays granted):
- Windows: an absolute path is no longer canonicalized, so files on network
  shares, on FUSE-backed volumes, over `MAX_PATH` or with reserved names can
  be dragged. A missing file or a path the shell cannot resolve now fails the
  call (`Error::InvalidShellPath`) where 2.1 panicked or did nothing;
  `beginNativeFileDrag` already turns a rejection into `false`.
- GTK backend: passes the button number, waits for `drag-end` before cleanup,
  percent-encodes URIs. Reachable only from a webview calling the plugin
  directly.
- macOS backend: unchanged.

pgp 0.21–0.23 (no code of ours changes for these):
- `verify_bindings` requires a primary-key self-signature (0.22): importing a
  key with none now fails with our "self-signatures do not check out" error.
- A public subkey that fails to parse is skipped where the whole key was
  rejected (0.23): such a key imports without that subkey, and the stored
  copy no longer holds it.
- With several key-expiration subpackets the last one counts (0.22).
- Ed25519 signatures are verified strictly (0.22.1); the signature type is
  checked for data signatures (0.21.1); text-mode hashing normalization
  changed (0.21.1; we canonicalize to CRLF before signing and verifying).
- Armor parsing is stricter (CRC24 over the decoded data, headers only at a
  line start, bounded header parsing) and tolerates whitespace in the base64.
- An RSA ciphertext shorter than the modulus now decrypts (0.23 fix); RSA
  secret keys with invalid primes are refused (0.22).

## Blocking questions for the user

1. **pgp 0.23.0 is one day old** (published 2026-12-19; Dependabot's cooldown
   here is 7 days). It is the only release that fixes the alert. Publisher
   account, crate checksum and the upstream changelog match the earlier
   releases. The Tauri 2.13 plan took the same exception for a security fix
   (its decision 9). Land now, or wait until 2026-12-26?
2. **pgp 0.23 pins three pre-release RustCrypto crates with `=`**:
   `sha1-checked` 0.11.0-rc.0 (SHA-1 with collision detection, used for v4
   fingerprints and SHA-1 signatures), `ed448-goldilocks` 0.14.0-pre.15 and
   `x448` 0.14.0-pre.12 (reached only by a correspondent's Ed448/X448 key).
   `src-tauri/Cargo.toml` holds `argon2` on 0.5 because "0.6 is an rc", so
   this is asked instead of assumed. There is no pgp release with `rsa` 0.10
   and without these pins. Accept them, or keep the alert open until a pgp
   release pins stable versions?

The drag half depends on neither answer. If the user says wait: T is
unchanged (its tests hold on 0.20 too), B does B1 only, and D does only the
drag items (`dependabot.yml` 14–16 and 54, the checklist's `drag` row, the
filemap row, the threat model's vendored-crate sentence, the todo box, the
`fileTreeDrag.ts` comment).

**Answered (user, 2026-12-20):** 1 — land now, the same security-fix
exception as Tauri 2.13. 2 — accept the three pre-release pins, which come
in only through pgp; record that in the `src-tauri/Cargo.toml` comment next
to `pgp`, so the `argon2` "rc" rule is not read as broken. Both are now fixed
decisions: the full plan runs (T, then B1 + B2, D in parallel).

## Flagged for user

3. **RUSTSEC-2026-0387 stays ignored**, now only because of our own `p256`
   0.13. Moving our own crates to the RustCrypto 0.14 generation (`p256`
   0.14, `rand` 0.10, `argon2` 0.6, `sha2` 0.11, `hmac`/`hkdf` 0.13,
   `aes-gcm` 0.11) would clear the last ignore and remove about 40 duplicate
   crates, but it touches phone pairing, the server vault, web push and the
   mail store's key derivation, and needs its own plan and live check.
4. **Linux could go back to the plugin's drag.** drag 2.2.0 fixes the empty
   payload and the unencoded URIs that `start_file_drag` was written around.
   Not done here.
5. **Dependabot alert #14 closes when the new lock reaches `main`**, not on
   the develop push.
6. The lock grows from 833 to 867 packages until item 3 is done.
7. The `rand >= 0.9` Dependabot ignore now also holds `rand010` on 0.10.

## Verification the user does (never run by an agent)

After the header's dev-build chip shows the landed commit, **Relaunch now**.

Mail, with the store that existed before the update:
1. Open Mail and unlock the store; **Keys** lists the same keys with the same
   fingerprints as before.
2. Open a mail that was encrypted to you before the update: it decrypts. Open
   a signed one: the signature chip is as it was (verified for a key you
   ticked).
3. Send yourself a signed and encrypted mail and open it from Sent and from
   the inbox.
4. Exchange one signed and encrypted mail each way with another client
   (Thunderbird or GnuPG): both sides decrypt and verify.
5. Generate a key for an account without one; copy its public half out.
6. Import an RSA private key (`gpg --export-secret-keys --armor`): it lists as
   RSA and **no timing warning line appears**. Open a mail encrypted to it.
   Use it for the account (confirm the prompt), send a signed mail, verify it
   in the other client.
7. Import a correspondent's RSA public key and send them an encrypted mail.
8. Help → the mail topic no longer mentions the RSA warning.

File drag-out (Files panel, with the export key held, or dragged past the
window edge):
9. Linux, X11 and Wayland: drag a file onto the desktop or a file manager and
   into a browser upload field; it arrives. (Our own GTK drag, unchanged.)
10. Windows, once a package exists: the same into Explorer and a browser; a
    file with a non-ASCII name; a file on a network share.
11. macOS, once a package exists: the same into Finder and a browser, with ⌥.
