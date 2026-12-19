# Copilot autocomplete (#45a)

Wired end to end behind the `copilot_completion` experimental flag, never run
live and never signed in (2026-09-18). Ollama stays the default and serves every
file Copilot does not: no consent, prose without text consent, flag or provider off.
That fallback is deliberate — it only ever moves work *onto* the machine.

Text files (Markdown, LaTeX, plain text including unclassified files) take a
second per-project opt-in, `copilot_text`, on top of code consent; dropping the
code consent drops it too. Notes and papers are what a code consent should not
quietly cover. Credential-shaped files (`.env*`, `*.env`, `.npmrc`, `.netrc`,
SSH keys, `*.pem`/`*.key`/…) never reach Copilot under any consent —
`policy::authorize_document` checks both the opened and the resolved name, and
`copilotSecretFile` mirrors it so those stay on Ollama. The editor's short
language ids are mapped to VS Code's (`ts`→`typescript`, `tex`→`latex`,
`plain`→`plaintext`) for `didOpen`.

The shared candidate contract keeps provider identity, document version, ranges,
opaque ids and the untouched language-server item. Only replacements preserving
the existing text on both sides of the caret become ghost insertions. Partial
acceptance counts UTF-16 units from the start of the original `insertText`, even
when editor line endings differ. Ollama streaming and cache behavior are behind
`OllamaCompletionProvider`; the editor still owns visibility and caret guards.

Consent is stored in Tabtivity's `settings.json`, never project metadata. The new
`completion_project_policies` map binds each project id to a canonical directory;
`local_only` overrides `copilot`. The backend policy rejects disabled providers,
changed roots and symlinks resolving outside the approved tree.
Commands must obtain project directory/remoteness from `services::remote` and
apply this policy before every document synchronization (`commands/copilot.rs`
`session()`); a refusal there also stops that project's server, as does turning
consent off or local-only on. Consent is written only by
`copilot_set_project_policy`, which resolves and canonicalizes the directory
itself — the webview never supplies a path.

## Remote projects

Remote consent stores `remote`, a backend-built identity of SSH host, user,
normalized port, configured remote root and canonical local mirror (if present).
`directory` stores the SFTP-canonical remote root at opt-in. Existing local
consent cannot authorize a remote project, or vice versa. An endpoint, root or
mirror change requires fresh consent. Granting consent requires an already
connected project; revocation works disconnected and always stops its server.

Remote buffers use a per-identity empty local workspace mounted read-only in
CLS's existing fence. No SSH credentials or remote tree are mounted; no buffer
is written to disk. Host paths receive virtual file URIs under `remote/`; local
mirror files under `local/`, keeping same-named files distinct. Mirrors still
use local canonical confinement and privacy checks. Host documents check both
the opened path and SFTP-canonical target, regular-file metadata, credential
exclusions, text consent and nested protected projects on that endpoint. Every
request rechecks the canonical host root and consent after asynchronous work.
SFTP uses only an existing connection whose recorded endpoint/root matches the
authorization snapshot, with a five-second bound; it never auto-connects.

Remote autocomplete is tagged untested until verified with a live SSH project
and a signed-in Copilot account. The language server's existing Linux platform
limit still applies to the computer running the app.

## Shape

One fenced server per consented project (`session.rs` `sessions()`), started on
the first completion or sign-in, stopped on revocation and at `RunEvent::Exit`,
restarted at most 3 times per 5 minutes. The fence (`process.rs`) mounts the
project and the install read-only, system libraries, and nothing of the home
folder; all server state is tmpfs. The webview sees candidate text, opaque
`<request>:<index>` ids, a device code and coarse `copilot_*` error codes. The
server's original items (with their acceptance command) stay in the backend,
keyed by id, scoped to the window-prefixed editor that was offered them, and die
with the document ticket. Server-to-client requests are all answered and grant
nothing (null configuration, `showDocument` refused). The editor closes its
document when hidden, on file/provider change and on unmount; the next request
re-opens it with current content.

**Consequence of RAM-only credentials:** sign-in is per project server and is
lost when that server stops (quit, revocation, crash), unless "Stay signed in"
is on.

**Stay signed in** (`credentials.rs`, opt-in `copilot_stay_signed_in`,
default off): after a finished device sign-in the session asks the server's
`auth/getGitHubToken` and keeps `{user, token}` in the OS keychain, one entry
per app account (`remote_credentials`, locked-keyring handling included); every
server start then sends `signInWithGithubToken {githubToken, user}` after
`didChangeConfiguration`. A reply of `NotSignedIn` (GitHub refused the token)
deletes the entry and leaves the server signed out; a server error or a timeout
keeps it: the server answers with an error when its own token fetch threw (no
network, HTTP 429), which judges nothing. Switching the
setting on while a server is signed in stores its token then; switching it off,
or signing out, deletes the entry. The token never reaches the webview, a log
line or the diagnostics ring (`copilot_account` reports only `remembered`).
With the setting off the keychain is never read: neither the card's status
poll nor the idle timer asks it (`credentials::restorable`), and `remembered`
is false.
Both request shapes come from reading the 1.565.6 server bundle (its handler
table and request schemas), not from a live account.

**Idle shutdown:** while a sign-in is remembered, a project's server stops
after 10 minutes without a completion request; the next request starts one
that signs in by itself. Without a remembered sign-in servers live until quit,
because a restart would sign the user out. The timer (one task, a round a
minute) ends with `stop_all` at exit.

## Diagnostics and errors (2026-11-14)

Each project keeps its server's last 200 `window/logMessage`, `$/logTrace` and
stderr lines in `Sessions` (not the session, so they outlive a server that
died or never finished starting), redacted (`gh?_…`, `github_pat_…`,
`Bearer …`) and cut to 500 characters; `copilot_diagnostics` serves them from
memory. Completion outcomes join that log as one line per change of outcome
(`completion: failed (<code>)`, `no suggestion`, `suggestions received`; never
candidate text; cancelled and outdated requests left out), so a failing editor
shows why in Details. A failed launch spends no restart budget, so "not installed" stays
visible. The document is authorized before a server starts. Proxy and CA
variables reach the server through bwrap's own environment, not its argument
list. The AI switch turning off stops every server, and none starts while it
is off: `session()` in `commands/copilot.rs`, the one caller of `get_or_start`,
asks the switch first (a click on Sign in included).

## Standalone protocol evidence

**1.565.6 (2026-11-14, pinned).** Installed as the native package alone
(`@github/copilot-language-server-linux-x64`) under an ignored scratch prefix.
`scripts/copilot-probe.py --sign-in`, unfenced with an isolated HOME/XDG:
initialize 1.565.6, incremental sync, error 1000, cancellation -32800, and an
anonymous `signIn` answered `PromptUserDeviceFlow` with a 9-character user
code, `https://github.com/login/device` and `github.copilot.finishDeviceFlow`
(never finished). The same against the umbrella package. The fenced ignored
test could not run where it was tried: that shell was itself inside an agent
fence, where bwrap cannot create a nested user namespace (its stderr now shows
in the test failure). The fenced run of 1.565.6, and with it the fence's
network binds for `signIn`, is still to be done from a normal shell.

**1.547.0 (2026-09-18).** On 2026-09-18, npm reported `@github/copilot-language-server` 1.547.0. Installed
without lifecycle scripts under `/tmp/tabtivity-copilot-probe`, outside the app's
dependencies. The npm package offers native Linux/macOS/Windows builds on x64
and arm64; upstream also documents Node >=20.8. Only Linux x64 was exercised.

Run without starting Tabtivity:

```
python3 scripts/copilot-probe.py /absolute/path/to/copilot-language-server
```

The probe uses synthetic content, isolated XDG/Copilot state, no inherited auth
environment, and discards server logs. Actual 1.547.0 output confirmed:

- Initialization reports server 1.547.0 and incremental sync (`change: 2`).
- didOpen/didChange/didFocus followed by inlineCompletion returns auth error 1000.
- An immediately cancelled inlineCompletion returns -32800.
- didClose, empty didFocus and shutdown/exit complete.

The same two results were reproduced through `session.rs` with the real server
**inside the fence** (ignored test, see the third-party checklist), so the
fence's mounts are sufficient for startup. `signIn`, the finishing
`workspace/executeCommand`, `signOut`, `checkStatus` and the `didChangeStatus`
fields are written from upstream's README and exercised only against a fake.

This does **not** prove signed-in suggestions, exclusions, workspace read limits,
credential persistence or cross-platform compatibility.

## Credential finding requiring resolution

Inspection of the distributed `dist/main.js` in 1.547.0 shows the server builds
its auth repository with `plaintextOnly()` at `<XDG_CONFIG_HOME>/github-copilot/auth.db`.
Its keytar/AES reader is migration support, not proof of encrypted new writes.
The probe creates a directory at `auth.db`, forcing the server's in-memory
fallback. It never calls signIn and does not access another editor's credentials.

Before exposing setup, implement and verify a deliberate credential policy:
session-only sign-in by default, optional OS-keychain persistence only if a
supported, verified interface allows it. Do not adopt another editor's tokens,
write token JSON, pass tokens to the webview, or log protocol payloads. The
in-memory fallback is verified for unauthenticated initialization only; its use
for production sign-in remains unproven. Workspace access also needs a process
boundary, account/project isolation, and signed-in exclusion tests.

## Remaining

Live verification with a real account (the Group M #45a checklist), which is
also the first test of the in-memory credential fallback under sign-in, of
exclusions and of what the server reads from the project. Non-Linux platforms
(`process::supported`). Quota/billing text is shown verbatim from
`didChangeStatus` in the settings card only. Candidate cycling re-requests and
indexes into the returned list rather than caching it. An unsaved new file is
refused (`authorize_document` needs a real file inside the project).

## Gate results (2026-09-18, after wiring)

`npm run build` passes; `npm test` 511 files / 5,454 tests; `cargo test` 2,406
lib tests + integration suites; clippy `-D warnings` clean; eslint 0 errors and
the same 31 pre-existing warnings, none in these files; `git diff --check` clean.

## Foundation checks (2026-09-18, before wiring)

`npm run build` passes (bundle-size warnings). Full `npm test` passes 510 files /
5,448 tests; the final editor-version/scope edits also pass the focused 33-test
autocomplete/provider/experimental run. `cargo test -q --manifest-path
src-tauri/Cargo.toml` passes outside the sandbox, including 2,391 library tests
and all integration suites. The sandboxed run failed unrelated socket/process
tests, so it is not the authoritative gate result. Clippy with `--all-targets --
-D warnings` passes. `npm run lint` exits 0 but reports 31 warnings outside the
Copilot changes; the repository's zero-warning target is not established.
`git diff --check` passes. `npm run backend:stale` reports no Tabtivity running.
No live app checks were performed. These results verify the foundation only,
not the unfinished end-to-end provider.
