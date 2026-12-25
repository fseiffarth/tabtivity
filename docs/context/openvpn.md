# OpenVPN tunnel

Referenced from `AGENTS.md`.

- The **OpenVPN tunnel is machine-wide, not project-scoped.** It runs elevated
  (`pkexec openvpn`) and Tabtivity passes it no routing flags, so a config that pushes
  `redirect-gateway` reroutes *the whole computer's* traffic — browser included — for
  as long as it is up, whichever project asked for it. Two consequences are baked in:
  it is tracked machine-level in `src/stores/remote/vpn/vpnStatus.ts` (keyed by config path, with
  a holder refcount — `releaseVpn` means a project logging out never pulls a tunnel out
  from under another project) and surfaced in the header by `VpnIndicator`, which is
  always present, lists every stored `.ovpn`, and can bring a tunnel **up or down with
  no project behind it**. Every UI that can start a tunnel says so before it does —
  and none of them offers a *second* one: while a tunnel is up machine-wide, every
  project-scoped OpenVPN block (the Connect modal, and the SSH section the
  new-project and extend-to-remote dialogs share) collapses to a one-line
  "tunnel already up" notice pointing at the header, via the shared
  `useVpnSectionVisible` gate + `VpnTunnelUpNotice`. The exception the gate keeps:
  a tunnel *that* dialog itself brought up stays expanded, so its log and its
  Disconnect remain where the user started it.
  Interactive (non-headless) tunnels are *armed* when their login PTY is built —
  `interactive_connect_argv` appends a `--writepid` Tabtivity owns and registers it, and
  refuses while a tunnel for that config is already up (a second claim would delete the
  live one's pidfile) — so a tunnel started in a login terminal is as visible and as
  killable as a headless one, and no longer outlives the app still owning the routing. Split-tunnelling is
  **not** implemented: whatever the `.ovpn` pushes still applies (TODO #82).
- **A headless login that cannot work is escapable, per tunnel.** Tabtivity's own login
  models exactly two secrets (account password, key passphrase); a config whose server
  asks anything else — a challenge/OTP, a second prompt — is unanswerable from the
  modal, and no amount of retyping changes that. The symptom is a loop: the saved
  credentials fail, the prompt opens, the password typed into it fails too. So every
  headless VPN surface offers the **non-headless flow for that one connect** —
  `VpnPasswordPrompt`'s "Log in in terminal" (always present, disabled only while an
  attempt is in flight, since that attempt's teardown is by *config* and would take the
  terminal tunnel with it), and, after a failed connect, the same offer in the two
  connect dialogs, which open their own embedded login terminal instead of a root tab.
  It is deliberately a **local** switch and never writes `connections_headless`: a mode
  is how the user wants Tabtivity to behave, not something a failed handshake decides for
  them. `lib/remote/vpn/vpnAutoConnect`'s `openVpnLoginInTerminal` is the one implementation of the
  handoff (arms the tunnel, opens the root tab, polls), shared with the paths that are
  always non-headless. The prompt rejects its caller with `VPN_TERMINAL_HANDOFF` —
  checked by every caller of `request`, because it is *not* a failure: the lamp is
  amber, the poll owns the outcome, and reading it as "no tunnel" would paint a login
  the user is still typing red.
- A tunnel can also be armed to **connect on launch** (`settings.vpn_auto_connect`,
  toggled per config in the `VpnIndicator` menu; `src/lib/remote/vpn/vpnAutoConnect.ts`). It is
  the machine-level twin of a project's `remote.auto_connect` and keeps the same
  promise — *it never prompts*: the opt-in is only offered when the credentials make
  the connect silent, and it is re-checked at launch, so a stale opt-in leaves the
  tunnel down. One config, not a set: two would be two claims on one machine's routing.
  With `connections_headless` off it instead opens a login tab in the root console
  (a PTY running `openvpn` itself, `pty_spawn`'s `login: vpn` — no shell; see
  `remote_credentials.md`), since Tabtivity handles no passwords in that mode.
- **Never elevate on a connect that cannot succeed.** `pkexec` authenticates the user
  *before* OpenVPN reads the config, so a doomed attempt is not a cheap failure — it
  costs a polkit dialog, and the modal that then collects the missing credential costs
  a second one. Every silent-connect path therefore asks `vpn_can_connect_silently`
  first (`src/lib/remote/vpn/vpnConnect.ts`) and goes straight to the modal when the answer is no.
  The missing credential was usually the `auth-user-pass` **username**: it lived only
  on a project's `OpenVpnSpec`, so a tunnel started from the header had none — the
  backend now keeps a copy beside the saved password (`openvpn_user_account`), saved
  and cleared by the same opt-in checkbox as the secrets.
- **One polkit prompt per tunnel, on connect — and closing Tabtivity never traps you.**
  Elevation is unavoidable to *build* a tunnel (tun device + routing), but stopping
  one is not: every tunnel Tabtivity starts, headless or from a login terminal,
  carries an owner-only `--management` socket on loopback, and teardown asks the root
  daemon to `signal SIGTERM` **itself** — nothing to elevate, so no second password.
  The endpoint sits beside the pidfile so a tunnel from a previous run stays
  stoppable after a restart. It is deliberately an *optimization*: an unconfirmed
  shutdown (or a config carrying its own `management` directive, which `--management`
  twice would turn into an options error) falls back to the old `pkexec kill`, so no
  path can silently strand a tunnel. And that fallback is asked **at most once** — on
  the close path, while the window is still on screen. Declining it does **not** block
  the quit: Tabtivity warns that the tunnel stays up and closes anyway, and records the
  refusal so the exit-time teardown does not raise a second, parentless polkit dialog
  after the window is gone (which is what used to leave the machine unusable).
  No teardown waits on the root child unboundedly (Linux): a connect that fails or
  times out is stopped by the socket, then the pidfile's elevated kill, then reaped
  within `REAP_TIMEOUT` (5 s); a child still alive then is **registered** like an up
  tunnel, never left running unregistered. A refused kill in `disconnect` keeps the
  entry and reports an error instead of forgetting a live tunnel (screen 2026-10-15 #9).
- **A tunnel survives the hourly rekey.** OpenVPN renegotiates TLS every
  `reneg-sec` (3600 s default) and re-authenticates the `auth-user-pass` account
  each time. Tabtivity deletes the credential files right after connect, so the
  old `--auth-nocache` made every tunnel die at exactly one hour (2026-10-25).
  OpenVPN now keeps the account in its own root memory for the tunnel's life
  (`--mlock` on Linux keeps it out of swap), `--persist-key` keeps the decrypted
  key across a reconnect, and rekeying stays on. A config with its own
  `auth-nocache` still drops unless its server pushes an `auth-token`.
- **A VPN-only mail or CalDAV account** (`require_vpn` on `MailAccount` /
  `CalDavAccount`, 2026-09-09) is the tunnel's one consumer outside remote projects.
  An institutional mailbox or calendar server is often reachable only from inside
  its network; without the gate every interval check burned a connect timeout,
  painted the header red, and nothing caught up when the tunnel returned. "VPN on"
  means **a tunnel this registry knows about** — `any_tunnel_up()` is
  `!active_configs().is_empty()`, headless or terminal-tab — so a tunnel from
  NetworkManager or WireGuard is invisible and a gated account never syncs; the
  dialogs say so. Enforced at each subsystem's one choke point (`mail_engine`'s
  `vpn_gate` before every operation, `commands::caldav::credentials` before the
  keyring is even read) with one shared sentence, `VPN_GATE_REFUSAL`. The frontend
  schedulers (`MailIndicator`, `CalDavSyncHost`; `src/lib/remote/vpn/vpnGate.ts`) skip a gated
  account quietly while down and check it on the tunnel's **rising edge** — a
  reconciled `false → true` only, never the store's first sight of a tunnel at
  launch, which would be a check at mount by the back door.
- **The phone shows the tunnel, read off disk.** The registries are the desktop
  window's memory and the phone sidecar is another process, so
  `disk_tunnel_up(state_dir)` scans the runtime folder's `*.pid` files instead
  (the evidence `adopt_config` uses) and `/api/v1/status` carries one word,
  `vpn: "up" | "down"`, null with no stored config. Home's header draws it as a
  pill beside the link's lamp. On Linux the pid must also be named `openvpn`
  (`/proc/<pid>/comm`): a tunnel that dies on its own leaves its pidfile behind,
  and after a reboot that pid is another program's. Like the desktop lamp it
  means *the daemon runs*: a tunnel that is re-handshaking still reads up.
- **The phone can reconnect it** (2026-11-30; `mobile_control::vpn`,
  `lib/mobileVpn.ts`): Connect a tunnel that is down, Restart one that is stuck;
  never disconnect. For phones with **root console access** only, since a tunnel
  reroutes the whole computer; rows carry an opaque id and the config's file name.
  - *Connect, Linux and macOS*: no dialog on the desktop's screen (nobody may be
    there). It opens a root-console **shell tab** (so the phone needs shells too)
    running `{stem}.phone.sh`, which runs `sudo openvpn … --daemon`: `sudo` asks on
    that terminal, Tabtivity never sees the password, and nothing that elevates later
    is installed. sudo's cached credential is dropped too: the script runs `sudo -k`
    (the same root-owned `sudo`) after the launch and on every way out (failure,
    HUP/INT/TERM; not a SIGKILL), since the tab is an ordinary shell afterwards and
    a ticket on its tty would make whoever types there root for sudo's timeout. The
    script is typed, not `exec`ed: a shell tab has no remain-on-exit, so a script
    that ended the tab would take a failed connect's messages off the phone. (The
    desktop's macOS login PTY runs `sudo openvpn` as its only program, no shell
    after it: nothing reads that tty but OpenVPN, and sudo ties its ticket to the
    tty's session, which ends with the tab.) A passwordless helper was rejected: Homebrew's `openvpn` is
    writable by the user, so it would be root for any unfenced program. It is not a
    login PTY: those are never in tmux, which is how the phone reaches a tab.
    `--daemon` so the tunnel does not hang on the tab; OpenVPN reads the credential
    files before it daemonizes (checked on 2.7.0), so the script removes them when
    `sudo` ends, and start and quit sweep leftovers. The claim, pidfile and
    management socket are a login terminal's. The script prints the log's new
    lines itself once a second; it has no `tail -f` child, whose stop signal could
    be lost and hang the script. A connect prepared and then not run (the
    phone's access went off while the keychain was read, or its tab could not be
    saved) is taken back at once: script, login file, log and claim
    (`discard_phone_connect`, through `openvpn_phone_connect_command`'s `unused`),
    after its tab if one was made. The claim and the log stay when another login
    of the config holds the claim, before or since (`phone_claims`): that one may
    still be at its password, and its tunnel must not come up untracked.
  - *Connect, Windows*: the interactive service needs no password, so it connects
    directly, and only with the login saved.
  - *Restart*: `signal SIGUSR1` over the management socket, **only while `state` says
    CONNECTED**. Sent between connections it becomes a SIGHUP, which re-reads options
    naming the deleted credential files and ends the daemon (both checked on 2.7.0).
    Such a tunnel is reconnecting already, and the phone says so. Windows' service
    tunnels have no socket: disconnect, then connect on the saved login.
- **Keep connected is a per-config switch, off by default** (`settings.vpn_keep_connected`,
  the VPN menu; 2026-11-25). A tunnel "gone after a long idle" is OpenVPN's
  `inactive` timer: the client exits *itself* after N seconds without real traffic
  (its keepalive pings do not count), and the server can push it. With the switch
  on, `keep_connected_args` adds `--inactive 0` and `--pull-filter ignore` for
  `inactive`, `ping-exit` and `session-timeout`; the file's own `ping-exit n`
  becomes `--ping-restart n`. Never `--session-timeout 0`: OpenVPN before 2.6
  rejects the option and the connect would fail. It is opt-in because it overrides
  what the VPN's operator asked the client to do; what the server enforces on its
  side still holds (it drops the client, which reconnects with the login it kept).
  The backend reads the list at connect, for headless and terminal tunnels alike,
  so a change applies from the next connect.
- **A tunnel that dies on its own says why.** The pipes are drained for the
  tunnel's whole life now (they used to be closed at the ready marker, which left
  OpenVPN writing into closed pipes and threw its last words away); the last 40
  lines per config stay in memory, a daemonized tunnel's come off its `--log`
  before the file is removed. `tunnel_end` classifies them by the signal OpenVPN
  names (`SIGTERM[soft,inactive]` …) and `vpnStatus.refresh` asks it for every
  drop it detects: the row reads "Ended on its own at …", a toast says it once and
  the header glyph stays amber until the menu is opened. No automatic reconnect: a
  connect costs a polkit prompt, and one raised at an empty desk times out.
