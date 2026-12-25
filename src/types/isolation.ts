/** Egress policy for a project VM (`docs/vm_projects_plan.md`): `off` = the
 *  guest reaches nothing; `proxy` (default) = only the allowlisting CONNECT
 *  proxy (agent APIs; denied CONNECTs are logged and surfaced); `open` = full
 *  NAT. The honest caveat the UI states for `proxy`: the agent can still
 *  exfiltrate *to the allowed endpoints* — the proxy narrows the channel, it
 *  cannot close it while a cloud agent runs. */
export type VmEgress = "off" | "proxy" | "open";

/** Per-project VM config (`docs/vm_projects_plan.md`) — the third trust tier:
 *  the whole project inside a locally booted QEMU/KVM VM, reached exclusively
 *  over SSH/SFTP, **no shared filesystem**. Chosen at creation (not a
 *  flip-anytime toggle); mutually exclusive with `sandbox`. */
export interface VmSpec {
  enabled: boolean;
  /** Guest memory in MiB (default 4096). */
  memory_mb?: number;
  /** Guest vCPUs (default 2). */
  cpus?: number;
  /** Overlay disk virtual size in GiB (default 32; qcow2 grows on demand). */
  disk_gb?: number;
  egress?: VmEgress;
  /** Extra allowlisted hosts for `proxy` egress (exact host or ".suffix"). */
  allow_hosts?: string[];
  /** Allow github.com (+ API/raw hosts) through the proxy. Opt-in, default
   *  off — the initial clone uses a *temporary* allow instead. */
  allow_github?: boolean;
  /** This VM is a contained mail reader: its agent tabs are served the root
   *  MCP's mail read tools while the box stays at the default proxy allowlist.
   *  Trusted only from the state-dir record, never the in-folder project.json. */
  mail_reader?: boolean;
}

/** `vm_doctor`'s verdict: can this machine boot project VMs, and if not, why
 *  (actionable, one reason per failed probe). A missing base image is not a
 *  failure — `fetch_command` is the one-click build-tab fetch. */
export interface VmDoctorReport {
  supported: boolean;
  ok: boolean;
  qemu: boolean;
  kvm: boolean;
  qemu_img: boolean;
  iso_tool?: string;
  disk_free_gb?: number;
  base_image_ready: boolean;
  baked_image_ready: boolean;
  reasons: string[];
  fetch_command?: string;
  bake_command?: string;
  /** Missing host *packages* (QEMU, qemu-img, arm64 firmware, a seed tool) as
   *  one install command, so the dialog offers a button that runs it rather
   *  than a sentence to retype. Absent when nothing missing is installable —
   *  a `/dev/kvm` permission problem and a full disk are reasons to read. */
  install_command?: string;
}

/** `vm_status`'s answer — what the pill glyph + VM settings render from. */
export interface VmStatus {
  configured: boolean;
  running: boolean;
  ssh_port?: number;
  egress?: VmEgress;
  blocked: VmBlockedReport;
}

/** Denied CONNECTs through the VM egress proxy — the exfiltration tripwire. */
export interface VmBlockedReport {
  total: number;
  recent: { target: string; at_secs: number }[];
}

/** Per-project container config (TODO #38). When `enabled`, every terminal and
 *  agent tab of the project execs into ONE session-lived Docker container that
 *  mounts only the project directory (plus minimal agent auth/state paths) at
 *  its identical host path. Absent = run on host. The hardening fields below
 *  are optional overrides; unset means the built-in default (see
 *  `services::sandbox` in the backend). */
/** Which of a project's tabs the container applies to.
 *
 *  `all` is the strict reading and the default (an older spec with no `scope`
 *  key deserializes to it, so no project loses containment on upgrade).
 *  `agents` contains agent tabs only and leaves shells, scripts and the viewer's
 *  Run/Debug tabs on the host — which is what makes a host toolchain (a `.venv`
 *  whose interpreter is a host symlink, conda, pyenv) usable without switching
 *  the container off. Classification is by the command that actually executes;
 *  see `services::sandbox::is_agent_cmd`. */
export type SandboxScope = "all" | "agents";

export interface SandboxSpec {
  enabled: boolean;
  /** Which tabs the container applies to. Unset = `"all"`. */
  scope?: SandboxScope;
  image?: string;
  /** In-repo Dockerfile (relative to the project dir); when set, the container
   *  is built from it (`tabtivity-<id>:latest`) instead of pulling `image`. */
  dockerfile?: string;
  /** `--pids-limit` (fork-bomb guard). Unset = generous built-in default. */
  pids_limit?: number;
  /** Hard memory cap, e.g. "4g" (`--memory`). Unset = unlimited. */
  memory?: string;
  /** CPU cap, e.g. "2" (`--cpus`). Unset = unlimited. */
  cpus?: string;
  /** Docker network, e.g. "none" for no egress (`--network`). Unset = bridge. */
  network?: string;
  /** Read-only root filesystem (`--read-only` + tmpfs /tmp). Default false. */
  readonly_rootfs?: boolean;
  /** Hash of the in-repo Dockerfile/devcontainer image last confirmed (O#143);
   *  opaque to the frontend beyond echoing it back in a `SandboxSourceDecision`. */
  spec_source_hash?: string;
}

/** What an in-repo Dockerfile/devcontainer declares (O#143) — detection only,
 *  reported by `set_project_sandbox`'s `needs_confirmation` outcome. */
export interface DetectedSpecSource {
  kind: "dockerfile" | "devcontainer_image";
  /** The Dockerfile path (relative) or the devcontainer `image` string. */
  value: string;
  /** SHA-256 hex of the deciding content — echo back verbatim in the decision. */
  hash: string;
}

/** The answer to a `needs_confirmation` outcome: `hash` must be the detected
 *  source's `hash` verbatim (a mismatched hash is refused, not applied). */
export interface SandboxSourceDecision {
  hash: string;
  adopt: boolean;
}

export type SandboxToggleOutcome =
  | { outcome: "applied"; spec: SandboxSpec }
  | { outcome: "needs_confirmation"; source: DetectedSpecSource };
