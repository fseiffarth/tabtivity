export interface OpenVpnSpec {
  /** Absolute path to the local `.ovpn` client config file. */
  config: string;
  /** Auth username for `auth-user-pass` configs (server-side username+password
   *  auth). Persisted (not a secret); the password is still prompted separately. */
  username?: string;
}

/** Verdict of `ssh_probe`: a silent, keychain-read-only reachability + auth check.
 *  `unreachable` distinguishes "this network can't reach the host" from "the host
 *  rejected the credential" — only the former warrants bringing a VPN tunnel up. */
export interface SshProbe {
  ok: boolean;
  unreachable: boolean;
  error: string;
}

/** A previously-used `.ovpn` config copied into Tabtivity's store, offered for
 *  reuse so a config need only be browsed for once. */
export interface StoredVpnConfig {
  /** Absolute path to the stored copy (passed to `openvpn_connect`). */
  path: string;
  /** Friendly display name (the original `.ovpn` file name). */
  name: string;
}

/** A globally connected worker machine (`stores/remote/globalMachines.ts`):
 *  authenticated once via the ordinary login mechanism, with no
 *  `remote_path` — project-free, unlike {@link ComputeHost}. Drag-and-dropped
 *  onto an SSH project to become a `shared_fs` compute host there (a value
 *  copy of this identity, not a reference). */
export interface GlobalMachine {
  id: string;
  user?: string;
  host: string;
  port?: number;
  label?: string;
  /** Opt-in to a silent connect on launch and whenever a VPN tunnel comes up
   *  (the machine-wide twin of a project's `RemoteSpec.auto_connect`). */
  auto_connect?: boolean;
}

/** One machine as it crosses the import/export boundary
 *  (`commands::global_machines::MachineIo`): the connection address + label
 *  only. An exported file carries no `user` and never a password — import
 *  supplies one shared username + password for the whole batch. `user` is an
 *  accepted field on a hand-authored file, so it is optional here. */
export interface MachineImportEntry {
  host: string;
  port?: number;
  label?: string;
  user?: string;
}

/** Which secrets a `.ovpn` config needs from the user (`openvpn_auth_needs`), so
 *  the UI shows exactly the fields that config will be asked for. The two are
 *  independent — a config can need both, and OpenVPN prompts for them separately,
 *  so supplying only one hangs the handshake on the other prompt. The local root
 *  password is a third secret, but polkit/`pkexec` collects that one, not Tabtivity. */
export interface VpnAuthNeeds {
  /** Bare `auth-user-pass`: server-side account auth, so a username is required. */
  username: boolean;
  /** An encrypted private key, whose passphrase OpenVPN asks for separately. */
  keyPassphrase: boolean;
}

/** Whether the config's key passphrase is a *separate* field from its password.
 *  When a config has an encrypted key but no `auth-user-pass` account, the single
 *  password field already *is* the key passphrase (it goes to `--askpass`), so a
 *  second field would be asking for the same secret twice. */
export const needsSeparateKeyPassphrase = (needs: VpnAuthNeeds): boolean =>
  needs.username && needs.keyPassphrase;

/**
 * What a project remembers about its HPC **workspace** and its **home anchor**
 * (`docs/hpc_workspace_plan.md`; backend `schema::project::HpcInfo`).
 *
 * It is persisted rather than re-derived because none of it survives the
 * workspace: the tooling's recovery path (`ws_restore`) is keyed by the workspace
 * *name*, and the host tree that would have named it is exactly what expiry
 * deletes. `logs_dir` additionally rescues **Watch** on an older job — with
 * `--output` routed into the home anchor, `scontrol`'s `<WorkDir>/slurm-<id>.out`
 * fallback points at a file that never existed.
 */
export interface HpcInfo {
  workspace_id?: string;
  workspace_path?: string;
  filesystem?: string;
  anchor_dir?: string;
  /** The anchor as the `$HOME`-relative path it was created from — kept so a
   *  re-anchor (moving to another workspace) passes the rel back instead of
   *  guessing it by chopping segments off the absolute one. */
  anchor_rel?: string;
  logs_dir?: string;
}

export interface RemoteSpec {
  user?: string;
  host: string;
  port?: number;
  remote_path: string;
  /** Optional OpenVPN tunnel brought up before reaching the host. */
  openvpn?: OpenVpnSpec;
  /** Opt-in: connect this project on launch/activation instead of waiting for the
   *  user to bring it up from the pill's connection lamp. Only offered when the
   *  connect can complete with no prompt (saved SSH password, or `key_auth`), and
   *  the connect path re-checks that — it never prompts. */
  auto_connect?: boolean;
  /** Recorded by the backend, not user-set: the last successful connect to this
   *  host used no password at all (key/agent auth). A passwordless host has nothing
   *  in the keychain, so this is the only way the UI can tell it is auto-connectable. */
  key_auth?: boolean;
  /** Display name for this machine, e.g. "gpu-2"; falls back to `host`. Shown
   *  wherever a project's hosts are listed side by side (System Monitor's source
   *  picker, the pill's connection lamps, `hostsForProject`). Distinct from the
   *  *project* name — this labels the machine, not the project. */
  label?: string;
  /** Absolute folder on this machine where agent CLIs install and keep their
   *  sessions and login instead of the login's home - for a host whose home
   *  quota is small. Agent tabs launched afterwards run with a `HOME` inside it.
   *  Absent = the host's own home. */
  agent_dir?: string;
  /** Persistent remote sessions (TODO #85): run this project's remote shell/script
   *  AND remote agent tabs inside a **tmux** session on the host, so a long run (or a
   *  live agent) survives an SSH drop, a laptop sleep, or Tabtivity quitting. **Default
   *  ON** — `undefined`/`true` mean enabled; only an explicit `false` (the pill's
   *  toggle) opts out. An agent tab's tmux persistence composes with its `--resume`
   *  restore (`tmux new-session -A` reattaches the live process, else runs `--resume`).
   *  See `persistSessionsEnabled`. */
  persist_sessions?: boolean;
  /** This spec reaches a **project VM** Tabtivity itself booted
   *  (`docs/vm_projects_plan.md`): host is loopback and port the per-boot QEMU
   *  forward. Written by the backend at creation/boot, never user-set. What a
   *  VM-aware surface (the pill glyph, the spawn guard) dispatches on. */
  vm?: boolean;
  /** Remote-only project (`docs/done/remote_only_projects_plan.md`): no local
   *  mirror; files, tabs and git all live on the host. Written by the backend
   *  at creation (or a conversion), read-only to the renderer. Absent = `vm`
   *  (a VM is remote-only). Read it through `isHostPinned`, never directly. */
  remote_only?: boolean;
}

/** An extra SSH "worker" machine a project runs experiments on
 *  (`docs/multi_host_remote_plan.md`). Its code is kept one-way in sync from the
 *  canonical source (the primary's local mirror) and its files are read-only —
 *  edits are forbidden, so there is no divergence and no destructive local-loss.
 *  The primary remote (`ProjectEntry.remote`) is unchanged. Extends `RemoteSpec`
 *  (flattened on the backend), so it carries the same user/host/port/remote_path/
 *  openvpn/auto_connect fields. */
export interface ComputeHost extends RemoteSpec {
  /** Stable id (e.g. "h1"); referenced by tab locations, the pool key, and the
   *  fan-out state. The primary is the implicit id `"primary"`. */
  id: string;
  /** Keep this worker's tracked tree synced to the source HEAD (default true). */
  sync_code?: boolean;
  /** Pull this worker's experiment OUTPUTS back only on demand (default false —
   *  outputs stay on the worker). */
  pull_outputs?: boolean;
  /** This machine reaches the project over a **shared filesystem**: it already
   *  sees the primary's project folder at `remote_path`, so Tabtivity copies no code
   *  to it and never runs git on it — shells just `cd` into the shared tree and
   *  run there. The default for a newly added machine (untick "Sync a copy" for
   *  the synced-copy worker instead). Schema default false for back-compat. */
  shared_fs?: boolean;
}

export interface RemoteEntry {
  name: string;
  is_dir: boolean;
}

/** Availability of the remote-project capabilities that depend on the platform.
 * Remote projects are SSH/SFTP-native (no FUSE mount), so only password auth and
 * VPN-gated (`openvpn`) hosts need anything beyond a stock `ssh`. */
export interface SshTooling {
  /** Whether non-interactive password auth works without installing anything.
   * Always true on Unix (OpenSSH's `SSH_ASKPASS`); on Windows it needs either
   * OpenSSH ≥ 8.4 (same askpass mechanism) or `sshpass` as the legacy fallback. */
  password_auth: boolean;
  /** `openvpn` + `pkexec` — required only for VPN-gated hosts. */
  openvpn: boolean;
  /** `rsync` on the local machine — enables the SSH-sync bulk fast-path. */
  rsync: boolean;
  /** The one-click line that installs what `openvpn` misses (Linux, Windows). */
  openvpn_install?: string | null;
}

/**
 * Format a remote project's location as `user@host:remote_path` (the `user@`
 * prefix is dropped when no user is set). Port is intentionally omitted — this
 * is an at-a-glance display string, and `host:port:path` would be ambiguous.
 */
export function formatRemoteTarget(remote: RemoteSpec): string {
  return `${remote.user ? `${remote.user}@` : ""}${remote.host}:${remote.remote_path}`;
}
