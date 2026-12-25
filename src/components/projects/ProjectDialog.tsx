import { useModalFocus } from "../../hooks/useModalFocus";
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { hasTokenFor, useGitHosts } from "../../lib/gitHosts";
import { Toggle } from "../common/Toggle";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  GitProvider,
  HostInitReport,
  ProjectEntry,
  SandboxToggleOutcome,
  VmDoctorReport,
} from "../../types";
import { resolveProjectDirectory } from "../../types";
import { basename } from "../../lib/paths";
import { cmdToKind, useTabsStore } from "../../stores/tabs";
import { useSettingsStore } from "../../stores/settings";
import {
  AGENT_SCAFFOLD_FILL_MODES,
  SCAFFOLD_FILL_OPTIONS,
  TERMINAL_OPTIONS,
  agentForScaffoldFillMode,
  buildDescriptionFillPrompt,
  buildScaffoldFillPrompt,
  collectScaffoldAgentFills,
  describeDetectedSpecSource,
  hostFolderNameProblem,
  isCloneUrl,
  joinRemotePath,
  providerFromCloneUrl,
  repoNameFromCloneUrl,
  sanitizeName,
  type ScaffoldPreviewItem,
} from "../../lib/projects/scaffold";
import { useRemoteSession, type RemoteStep } from "./useRemoteSession";
import { RemoteProjectSection } from "./RemoteProjectSection";
import { HpcWorkspaceExtras, HpcWorkspaceFields } from "./HpcWorkspaceFields";
import { useHpcWorkspace } from "./useHpcWorkspace";
import { useProjectsStore } from "../../stores/projects";
import { Dropdown } from "../common/Dropdown";
import { runInstallInTab, containerBuildShell, PROVIDER_CLI_INSTALL, MAC_GIT_INSTALL } from "../../lib/installCommand";
import { UntestedTag } from "../common/UntestedTag";
import { IS_HOST_MAC, IS_HOST_WINDOWS } from "../../lib/platform";
import { connectCreatedRemoteProject } from "../../lib/remote/remoteConnect";
import { useT } from "../../lib/i18n";
import { ErrorNote } from "../common/ErrorNote";
import { useDialogs } from "../common/PromptDialogs";
import type { AgentPrivacyChange } from "../../lib/projects/localModelsOnly";
import { clearProjectDialogMemory, readProjectDialogMemory, writeProjectDialogMemory } from "./projectDialogMemory";
import { NAMES } from "../../lib/brand";
import { usePoll } from "../../lib/usePoll";
import { isHpcHost } from "../../lib/remote/hpc/hpcHost";
import { CloseIcon } from "../common/icons/Icon";
import { TagChipsField } from "./CategoryEditor";
import { isServerClient } from "../../lib/transport/linkState";

/** OS-appropriate command to install git, used by the one-click "Install git"
 *  prompt shown when creating/importing a git-backed project on a machine with
 *  no `git` on PATH (`scaffold_project`'s `git init` would otherwise silently
 *  no-op, registering a git-typed project with no repo). */
const GIT_INSTALL_CMD = IS_HOST_WINDOWS
  ? "winget install --id Git.Git -e --source winget"
  : IS_HOST_MAC
    ? MAC_GIT_INSTALL
    : "sudo apt-get install -y git";

/** One step of a create/import submit, as the footer's progress list names it. */
type SubmitStep = "clone" | "register" | "privacy" | "container" | "workspace" | "hostSetup" | "agents" | "publish";

/** Where an import's files come from: a folder already on this machine, a
 *  repository cloned from GitHub/GitLab (any git URL), or a *fork* of one —
 *  the same clone, preceded by creating the user's own copy of the repository
 *  on the host so there is something to push to. */
export type ImportSource = "folder" | "git" | "fork";

/** The agent docs that are pointers to AGENTS.md rather than instructions of
 *  their own. New projects no longer get them (the preview lists only the
 *  default docs), but an imported folder may already hold some, and the fill
 *  dropdown would otherwise invite writing guidance into a file that should
 *  carry none — AGENTS.md is where it belongs. */
const AGENT_POINTER_DOCS = new Set(["CLAUDE.md", "GEMINI.md"]);

/** The already-registered project a new one would collide with, as the backend's
 *  `check_project_site` reports it. `kind` is a machine token so the wording can
 *  live in `i18n.ts` ×5 — the same split `lib/browser.ts` makes for the
 *  navigation gate's refusal reasons. */
interface ProjectConflict {
  id: string;
  name: string;
  kind: "directory" | "mirror" | "remote-path";
}

const CONFLICT_KEY = {
  directory: "projectDialog.conflictDirectory",
  mirror: "projectDialog.conflictMirror",
  "remote-path": "projectDialog.conflictRemotePath",
} as const;
export function ProjectDialog({
  kind,
  initialImportSource = "folder",
  onClose,
  onProject,
}: {
  kind: "new" | "import";
  initialImportSource?: ImportSource;
  onClose: () => void;
  onProject: (project: ProjectEntry) => void | Promise<void>;
}) {
  const t = useT();
  const { confirmAction, showMessage, dialogs } = useDialogs();
  // The answers the dialog had when it was last closed (`projectDialogMemory`).
  const [memory] = useState(() => readProjectDialogMemory(kind));
  const defaultAgentCmd = useSettingsStore((s) => s.settings?.default_agent_cmd ?? "claude");
  // A GitHub/GitLab "connection through Tabtivity" = a host token saved in
  // Settings → Git Hosting (the credential publishing actually uses). Used to
  // decide whether picking a "Push to GitHub/GitLab" git type can proceed or
  // should first send the user to set the connection up.
  const gitHosts = useGitHosts();
  // The default (first) host's profile URL says which provider a publish goes
  // to when none was picked.
  const gitProfileUrl = gitHosts?.[0]?.profile_url ?? "";
  const [projectsRoot, setProjectsRoot] = useState(memory.projectsRoot ?? "");
  // Whether the location is the user's own pick (remembered) rather than the
  // backend default (re-read at every open).
  const [projectsRootPicked, setProjectsRootPicked] = useState(!!memory.projectsRoot);
  // Remote (SSH) projects only: the chosen parent dir for the LOCAL mirror (the
  // synced working copy). The mirror lands at `<mirrorParent>/<name>`. Seeded
  // from the backend default (`projects-ssh` root) so it matches
  // `default_remote_mirror`; editable via the "Local location" picker.
  const [mirrorParent, setMirrorParent] = useState("");
  const [name, setName] = useState(memory.name ?? "");
  // The folder a remote New (or host clone) makes on the host, as the user typed
  // it. `null` = not edited: it follows the project's sanitized name.
  const [hostFolder, setHostFolder] = useState<string | null>(null);
  const [description, setDescription] = useState(memory.description ?? "");
  const [descriptionFillMode, setDescriptionFillMode] = useState(memory.descriptionFillMode ?? "manual");
  // Tags, stored right after the project is registered (`applyTags`).
  const [tags, setTags] = useState<string[]>([]);
  // Local models only (`services::agent_privacy`), asked for at creation: stored
  // right after the project is registered, before any of its tabs can open.
  // Always starts off; the dialog memory does not carry it.
  const [localModelsOnly, setLocalModelsOnly] = useState(false);
  // Same default the import-source dropdown applies when the source is switched
  // by hand (`changeImportSource`) — a dialog opened *directly* on the clone
  // source (the New-tab menu's "Import from GitHub…") starts on the same answer
  // instead of on "Local repo only", which no cloned repository is.
  // An import's follows its source (folder origin, clone URL); a New's is remembered.
  const [gitType, setGitType] = useState(
    kind === "import"
      ? initialImportSource !== "folder" ? "remote-private" : "local"
      : memory.gitType ?? "local",
  );
  // Whether the user has answered the Git hosting field themselves. The clone
  // URL fills that field on their behalf (provider + visibility, below), and an
  // explicit pick must survive every later URL keystroke.
  const [gitTypeTouched, setGitTypeTouched] = useState(false);
  // What the repository being cloned says about itself: `"public"`/`"private"`
  // from the anonymous `git_remote_visibility` probe, `"unknown"` when the host
  // wouldn't say (offline, self-hosted, a URL that isn't a repo). `null` while
  // no probe has answered for the URL currently in the field.
  const [cloneVisibility, setCloneVisibility] = useState<string | null>(null);
  // A folder import's own `origin` (`git_folder_origin`); `null` when the folder
  // is not a repository, has no `origin`, or the origin is no hosted URL. An
  // origin means the folder is already hosted: it fills the Git hosting field
  // the way a clone URL does, and nothing new is published for it.
  const [folderOrigin, setFolderOrigin] = useState<string | null>(null);
  const [mode, setMode] = useState("keep");
  const [skipScaffold, setSkipScaffold] = useState(memory.skipScaffold ?? false);
  // Trust tier at creation time (`docs/vm_projects_plan.md`): where the
  // project's tabs — and for the VM tier, its whole tree — live. `null` =
  // untouched, so the row tracks the source default until the user states a
  // preference; an explicit choice then sticks even if the import source
  // changes under it. (Subsumes the old boolean container choice.)
  const [tierChoice, setTierChoice] = useState<"local" | "container" | "vm" | null>(memory.tierChoice ?? null);
  // `vm_doctor`'s verdict — probed once per dialog open; `null` while pending
  // (the VM option simply isn't offered until it answers).
  const [vmDoctor, setVmDoctor] = useState<VmDoctorReport | null>(null);
  // Whether the doctor's install button has been clicked: the report is probed
  // once per open, so without a re-probe the tier would stay unavailable in the
  // dialog the install was started from.
  const [vmInstalling, setVmInstalling] = useState(false);
  // A VM boot in flight after create — first boot runs cloud-init and can take
  // a minute, so the dialog says what it is waiting on.
  const [bootingVm, setBootingVm] = useState(false);
  const [sourceDir, setSourceDir] = useState("");
  // Import source: an existing local folder, or a clone from GitHub/GitLab.
  const [importSource, setImportSource] = useState<ImportSource>(initialImportSource);
  const [repoUrl, setRepoUrl] = useState("");
  // Fork source only: which hosting provider drives the fork. "" = read it off
  // the URL's host, which is what a github.com/gitlab.com URL says on its own;
  // a self-hosted instance names neither, so it can also be picked explicitly.
  const [forkProvider, setForkProvider] = useState("");
  // Whether that provider's CLI (`gh`/`glab`) is on PATH. `null` while probing,
  // so a pending probe never blocks submit or flashes the install banner.
  const [forkCliAvailable, setForkCliAvailable] = useState<boolean | null>(null);
  // Which hosting provider a "Push to GitHub/GitLab" project is published to.
  // "" follows the Tabtivity connection — the Settings → Git Hosting profile URL is
  // the only provider signal a *global* token carries, same sniff the pill's
  // publish window makes.
  const [publishProvider, setPublishProvider] = useState(memory.publishProvider ?? "");
  // Whether that provider's CLI is on PATH here (`null` while probing, so a
  // pending answer never blocks submit or flashes the banner) — the publish runs
  // it, exactly as the pill's Publish… does.
  const [publishCliAvailable, setPublishCliAvailable] = useState<boolean | null>(null);
  // The project this dialog already created, when the publish that follows it
  // failed. A retry must publish *only*: the folder, the scaffold and the
  // registry entry are already written, and creating again would collide with
  // them.
  const [pendingPublish, setPendingPublish] = useState<ProjectEntry | null>(null);
  // Remote (SSH) projects only (D12/D13): keep the synced local mirror — the
  // default — or work on the host alone (a remote-only project: no mirror, every
  // tab, file and git call on the host).
  const [keepLocalCopy, setKeepLocalCopy] = useState(true);
  // A project was made from the typed name and description: they are not
  // offered again, the choices are.
  const [draftUsed, setDraftUsed] = useState(false);
  // The remote-only "Connect when I open this project" card (D14). `null` =
  // untouched, so it follows `autoConnectDefault` until the user answers it.
  const [autoConnectChoice, setAutoConnectChoice] = useState<boolean | null>(null);
  // A remote-only New whose host setup (connect → `remote_project_init_host`)
  // failed after the project was created. A retry runs that setup alone, then
  // the agent tab the first attempt skipped — the `pendingPublish` pattern.
  const [pendingInit, setPendingInit] = useState<{
    project: ProjectEntry;
    descriptionAgent: string;
  } | null>(null);
  const [initializing, setInitializing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [scaffoldPreview, setScaffoldPreview] = useState<ScaffoldPreviewItem[]>([]);
  const [scaffoldFillModes, setScaffoldFillModes] = useState<Record<string, string>>({});
  const [scaffoldError, setScaffoldError] = useState("");
  const [manualValidationConfirmed, setManualValidationConfirmed] = useState(false);
  const [error, setError] = useState("");
  // The project this one would land on top of, if any (see the pre-check effect).
  const [conflict, setConflict] = useState<ProjectConflict | null>(null);
  // A new local project's destination folder is already on disk (see the
  // pre-check effect): the backend refuses to create a project over it.
  const [folderExists, setFolderExists] = useState(false);
  const [busy, setBusy] = useState(false);
  // What a running submit is doing, shown as a step list in the footer instead
  // of a bare "Working…": the steps this submit will run, the one it is on and
  // since when. Null outside the main create/import path (the publish/host-setup
  // retries and the VM path keep their own one-line messages).
  const [progress, setProgress] = useState<{
    steps: SubmitStep[];
    current: number;
    since: number;
  } | null>(null);
  const [progressNow, setProgressNow] = useState(() => Date.now());
  const tickProgress = useCallback(() => setProgressNow(Date.now()), []);
  usePoll(tickProgress, 1000, { enabled: progress !== null });
  // A stray click outside or an Escape must not hide a running submit: the
  // backend work carries on regardless, but its progress and any error would
  // have nowhere to show. Cancel and the close button still close it.
  const dismissUnlessBusy = () => {
    if (!busy) onClose();
  };
  const modalRef = useModalFocus(dismissUnlessBusy);
  // Whether `git` is on PATH on this machine. `null` while still probing (never
  // block submit or show the install banner on that transient state); checked
  // once per dialog open since installing git mid-dialog is rare enough not to
  // warrant polling — the banner just won't self-clear without a reopen.
  const [gitAvailable, setGitAvailable] = useState<boolean | null>(null);
  // Optional SSH + OpenVPN + remote-browser lifecycle (see useRemoteSession).
  const remote = useRemoteSession({ kind });
  const {
    isRemoteProject,
    isRemote,
    winManual,
    step,
    setStep,
    remoteReady,
    remoteBrowsePath,
    remoteChosenPath,
    setRemoteChosenPath,
    rememberChosenPath,
    toggleRemoteProject,
    buildRemoteSpec,
  } = remote;
  // Remote projects walk a stepped flow (connect → browse → details); the
  // name/git/description body only appears on the final "details" step. Local
  // projects ignore steps and show their single form.
  const showDetails = !isRemoteProject || step === "details";
  // A remote project created without a local copy (engine rule 1: sent as the
  // top-level `remoteOnly`, the backend writes the spec field).
  const remoteOnly = isRemoteProject && !keepLocalCopy;
  // The browsed host, for the HPC warning (D9) and the auto-connect pre-tick.
  const remoteTarget = remote.remoteConn
    ? {
        user: remote.remoteConn.user ?? undefined,
        host: remote.remoteConn.host,
        port: remote.remoteConn.port ?? undefined,
      }
    : null;
  const hostIsHpc = useSettingsStore((s) => isHpcHost(s.settings, remoteTarget));
  // D14: pre-tick auto-connect only when it can be silent — the dialog signed in
  // headless with no password at all (key/agent auth; a terminal sign-in may have
  // typed one) — and never for an OpenVPN tunnel (auto-connecting one reroutes the
  // machine's traffic without a prompt) or an HPC host (never dialled unattended).
  const usesVpn = remote.vpnEnabled && remote.vpnConfig !== "";
  const silentConnect =
    isRemote && remote.headless && !remote.sshViaTerminal && !remote.remotePassword;
  const autoConnectDefault = silentConnect && !usesVpn && !hostIsHpc;
  const autoConnect = remoteOnly && !hostIsHpc && (autoConnectChoice ?? autoConnectDefault);
  // Step order for the footer's Back/Next; Windows non-headless has no browse
  // step (it types the path in the connect step instead).
  const remoteSteps: RemoteStep[] = winManual
    ? ["connect", "details"]
    : ["connect", "browse", "details"];
  const stepIdx = remoteSteps.indexOf(step);
  const goBack = () => setStep(remoteSteps[Math.max(0, stepIdx - 1)]);
  const goNext = () => setStep(remoteSteps[Math.min(remoteSteps.length - 1, stepIdx + 1)]);
  const canNext =
    step === "connect"
      ? winManual
        ? remoteChosenPath.trim() !== ""
        : isRemote
      : step === "browse"
        ? remoteChosenPath.trim() !== ""
        : false;
  const safeName = sanitizeName(name);
  const targetDir = safeName && projectsRoot ? `${projectsRoot}/${safeName}` : "";
  // Cloning from a hosting service. A remote (SSH) project's tree lives on the
  // host and is never cloned locally, so the two are mutually exclusive. A fork
  // import *is* a clone import — same URL field, same destination, same "keep"
  // registration — with the fork created first, so it shares every branch below
  // and only adds the provider row.
  const isForkImport = kind === "import" && !isRemoteProject && importSource === "fork";
  // A remote-only project can clone too: on the host, in a visible tab (`hostClone`).
  const isCloneImport =
    (kind === "import" && (!isRemoteProject || remoteOnly) && importSource === "git") ||
    isForkImport;
  const hostClone = remoteOnly && isCloneImport;
  const isHostedFolderImport =
    kind === "import" && !isRemoteProject && importSource === "folder" && folderOrigin !== null;
  // An import whose repository already lives on a host: there is an `origin` to
  // push back to, so the create-time publish and its token gate do not apply.
  const alreadyHosted = isCloneImport || isHostedFolderImport;
  // Where that repository is hosted: the URL being cloned, or the folder's origin.
  const hostedUrl = isCloneImport ? repoUrl : (folderOrigin ?? "");
  // Which provider a fork goes through: the explicit pick, else what the URL's
  // host says. "" means "can't tell" — the user has to choose before submitting.
  const forkProviderResolved = (forkProvider || providerFromCloneUrl(repoUrl)) as
    | "github"
    | "gitlab"
    | "";
  // The hosting provider of the repository this import comes from, as the URL's
  // own host names it ("" for a self-hosted host that names neither). A fork's
  // explicit "Host type" pick wins, since that row exists exactly for the hosts
  // the URL can't classify. This is what the created project records as
  // `git_provider`, so a cloned project carries its host from the first second
  // instead of waiting for the `origin` sniff to badge it — and it is what fills
  // the Git hosting field below. A folder import that already has an origin
  // gets the same from that origin.
  const originProvider: GitProvider | "" = isForkImport
    ? forkProviderResolved
    : alreadyHosted
      ? providerFromCloneUrl(hostedUrl)
      : "";
  const forkCli = forkProviderResolved ? PROVIDER_CLI_INSTALL[forkProviderResolved] : null;
  // Same shape as the git-install banner: only claim the CLI is missing once the
  // probe has actually answered.
  const needsForkCliInstall = isForkImport && forkCliAvailable === false && forkCli !== null;
  // The *site* this project would occupy — the same identity the backend's
  // `find_project_conflict` compares, so the warning here and the command's
  // refusal can never disagree about what "already imported" means. A remote
  // project is its host path; a local one is the folder it ends up in, which for
  // a copy import is the destination rather than the source it copies from.
  // A host clone lands in `<browsed>/<name>`, made empty by the backend, like a New.
  const remoteJoinsName = kind === "new" || hostClone;
  // That folder's name: the user's own spelling once edited, else the project name.
  const hostFolderName = hostFolder === null ? safeName : hostFolder.trim();
  const hostFolderProblem =
    isRemoteProject && remoteJoinsName && hostFolder !== null ? hostFolderNameProblem(hostFolder) : "";
  // A cluster's workspace as the project's home on the host. Offered where this
  // dialog makes the host folder; an import's folder is already where it is. A
  // clone needs that folder empty.
  const ws = useHpcWorkspace({
    enabled: isRemoteProject && isRemote && remoteJoinsName && showDetails,
    conn: remoteJoinsName ? remote.remoteConn : null,
    password: remote.remotePassword,
    safeName,
    emptyFolder: hostClone,
  });
  // The folder the project's own is made in: the workspace, else the browsed one.
  const remoteParent = (remoteJoinsName && ws.root) || remoteChosenPath;
  const projectRemoteSpec = () => {
    const spec = buildRemoteSpec(hostFolderName, remoteJoinsName);
    return spec && remoteParent !== remoteChosenPath
      ? { ...spec, remote_path: joinRemotePath(remoteParent, hostFolderName) }
      : spec;
  };
  const checkedRemote = isRemoteProject ? projectRemoteSpec() : undefined;
  const checkedDir = isRemoteProject
    ? ""
    : kind === "new" || isCloneImport || mode === "copy"
      ? targetDir
      : sourceDir;
  // Which provider the publish goes through: the explicit pick, else what the
  // default host's profile URL says (GitHub when it says nothing).
  const publishProviderResolved: GitProvider =
    publishProvider === "github" || publishProvider === "gitlab"
      ? publishProvider
      : gitProfileUrl.toLowerCase().includes("gitlab")
        ? "gitlab"
        : "github";
  // "Push to GitHub/GitLab" was chosen, but no Tabtivity connection is set up yet.
  // Here "remote" is the git push target (a hosting service), distinct from the
  // SSH host the files may live on — see the git-hosting hint below.
  const wantsRemoteGit = gitType === "remote-private" || gitType === "remote-public";
  const gitConnected = hasTokenFor(gitHosts, publishProviderResolved);
  // A clone (or a folder with an origin) is exempt: the gate exists because
  // publishing a *new* repo needs a token, and a hosted repo already has an
  // origin to push back to. (The clone itself only needs the token when the
  // repo is private, which the URL field's own hint covers.)
  const needsGitConnection = wantsRemoteGit && !gitConnected && !alreadyHosted;
  // The container toggle, asked here rather than only in the pill menu, because
  // this is the one moment it is cheap: flipping it later restarts every tab of
  // the project (and costs a non-resumable agent its conversation). Same
  // availability gate as the menu item — a remote project's tabs already run on
  // its host. Every desktop otherwise: on Windows the backend spells the mounts
  // for Docker Desktop (`sandbox::container_path`).
  const containerAvailable = !isRemoteProject;
  // The VM tier is offered for a NEW project or a plain clone import — the two
  // creation shapes whose bytes can land inside the guest directly (a clone
  // runs *inside* the VM; a new project starts empty there). A folder/fork
  // import would need a host→VM data move that v1 doesn't do, and an SSH
  // remote project already has its own host.
  const vmSelectable =
    !isRemoteProject && (kind === "new" || (kind === "import" && importSource === "git"));
  const vmOk = vmSelectable && vmDoctor?.ok === true;
  // Recommended tier: an import (a folder, a clone, a fork) is exactly the
  // case where build scripts and agent-facing docs the user hasn't read are
  // about to run — recommend the **VM** when the doctor probe passes
  // (`docs/vm_projects_plan.md`). Otherwise Local: the container is never the
  // default — it needs Docker, which many machines lack, and a project
  // defaulted into it would fail at its first tab. It stays one pick away.
  // A new project starts empty; nothing to contain yet, so Local.
  const tierDefault: "local" | "container" | "vm" =
    kind === "import" && vmOk ? "vm" : "local";
  // The effective tier: the explicit choice (degraded to Local if the import
  // source moved under it), else the recommendation.
  const tierRaw = tierChoice ?? tierDefault;
  const tier: "local" | "container" | "vm" =
    (tierRaw === "vm" && !vmOk) || (tierRaw === "container" && !containerAvailable)
      ? "local"
      : tierRaw;
  const runInContainer = tier === "container";
  const isVmProject = tier === "vm";
  // The backend covers a project on this machine, contained or not
  // (`agent_privacy::check_enable` refuses a remote or VM project): a container
  // project's local-model tabs run host-bound, in the agent sandbox.
  const localOnlyOffered = !isRemoteProject && tier !== "vm" && !isServerClient(); // D4: no setter in a browser
  const localOnly = localOnlyOffered && localModelsOnly;
  // A git repo is created LOCALLY even for a remote (SSH) project — the local
  // mirror scaffolds with `git init` the same way a local project does — so this
  // gates on the chosen git type alone, not on isRemoteProject. A clone import
  // needs `git` too (`git_clone` shells out to it) regardless of gitType.
  // A VM project's git work (init/clone) runs inside the guest, whose baked
  // image carries git — the local machine's PATH is irrelevant there.
  // A remote-only project's git (init, clone) runs on its host, too.
  const needsGitInstall =
    !isVmProject &&
    !remoteOnly &&
    gitAvailable === false &&
    (gitType !== "none" || isCloneImport);

  // Whether *this* creation publishes the repository itself.
  //
  // "Push to GitHub/GitLab" used to be recorded and nothing more: the project
  // came out labeled `remote-private` with no repo on the host, no `origin`, and
  // nothing pushed — the actual publish waited in the pill's Publish… menu. It
  // now happens here, through the same `publish_project` that menu drives.
  //
  // Excluded, because for them the create-time publish is not the right move:
  //  - a clone/fork import, or a folder import with an `origin`, is already
  //    hosted — publishing it would create a second repository;
  //  - a VM project's tree lives in the guest, whose git has no provider login
  //    (and, under a closed egress policy, no route to one);
  //  - a work-remote project publishes from its lockstep mirror, and lockstep
  //    has not yet had a chance to confirm the mirror holds the host's commits —
  //    `publish_project` rightly refuses until it does;
  //  - a *new* project with scaffolding skipped is the one shape that ends up
  //    with no local repository at all (`skip_scaffold` never runs `git init`),
  //    so there is nothing to create a hosted repo from. An import can skip the
  //    scaffold and still be a repo, so it is not excluded.
  // The VM and work-remote cases keep the dropdown's recorded intent and are
  // told, below, that the repository is published from the project menu instead.
  const publishesAtCreation =
    wantsRemoteGit &&
    !alreadyHosted &&
    !isVmProject &&
    !isRemoteProject &&
    !(kind === "new" && skipScaffold);
  const publishCli = PROVIDER_CLI_INSTALL[publishProviderResolved];
  // Same shape as the fork banner: only claim the CLI is missing once the probe
  // has actually answered.
  const needsPublishCliInstall = publishesAtCreation && publishCliAvailable === false;

  // Switching the import source resets the git-hosting default to the one that
  // fits it: a clone comes from a host, a plain folder does not. Both remain
  // freely overridable in the dropdown below.
  const changeImportSource = (next: ImportSource) => {
    setImportSource(next);
    setGitType(next === "folder" ? "local" : "remote-private");
    // The new source gets to fill the field again: a clone's own repository
    // answers for it (provider + visibility), a folder has nothing to say.
    setGitTypeTouched(false);
  };

  const setRepoUrlAndName = (url: string) => {
    setRepoUrl(url);
    // Pre-fill the project name from the repo's own name, but only while the
    // user hasn't typed one of their own (and only while it still matches what
    // the previous URL suggested, so backspacing the URL keeps updating it).
    const suggested = repoNameFromCloneUrl(url);
    setName((cur) => (cur === "" || cur === repoNameFromCloneUrl(repoUrl) ? suggested : cur));
  };

  // Send the user to Settings → Git Hosting to establish the GitHub/GitLab
  // connection. The project dialog stays open (so the half-filled form isn't
  // lost); once a token is saved the `needsGitConnection` notice clears live.
  // Git Hosting is its own settings sub-panel, so open it directly.
  const openGitHostingSettings = () => {
    window.dispatchEvent(new CustomEvent("app:open-settings", { detail: "git" }));
  };

  useEffect(() => {
    if (memory.projectsRoot) return;
    invoke<string>("projects_root_dir").then(setProjectsRoot).catch(() => {});
  }, [memory.projectsRoot]);

  // Every answer is kept as it changes, so however the dialog closes the next
  // one opens on them (`projectDialogMemory`).
  useEffect(() => {
    // A New dialog that made its project starts the next one from the defaults.
    if (draftUsed && kind === "new") {
      clearProjectDialogMemory(kind);
      return;
    }
    writeProjectDialogMemory(kind, {
      projectsRoot: projectsRootPicked ? projectsRoot : undefined,
      gitType: kind === "new" ? gitType : undefined,
      publishProvider,
      tierChoice: tierChoice ?? undefined,
      descriptionFillMode,
      skipScaffold,
      name: draftUsed ? undefined : name,
      description: draftUsed ? undefined : description,
    });
  }, [
    kind, projectsRoot, projectsRootPicked, gitType, publishProvider, tierChoice,
    descriptionFillMode, skipScaffold, name, description, draftUsed,
  ]);

  useEffect(() => {
    invoke<boolean>("git_available").then(setGitAvailable).catch(() => setGitAvailable(false));
  }, []);

  // The VM doctor probe (qemu/KVM/seed tool/base image), once per open — it
  // decides whether the VM tier is offered at all, and carries the one-click
  // fetch/bake commands for a missing base image.
  useEffect(() => {
    invoke<VmDoctorReport>("vm_doctor")
      .then(setVmDoctor)
      .catch(() => setVmDoctor(null));
  }, []);

  // …and again while the install button's terminal is working, so the tier
  // appears in the dropdown the moment QEMU lands instead of after a reopen.
  // Only runs after that click, and stops as soon as the doctor is happy.
  // With the window in front (`usePoll`); the install tab blurs nothing.
  const recheckVmDoctor = useCallback(
    () => invoke<VmDoctorReport>("vm_doctor").then(setVmDoctor).catch(() => {}),
    [],
  );
  usePoll(recheckVmDoctor, 6000, { enabled: vmInstalling && !vmDoctor?.ok, immediate: false });

  // A clone import knows where its repository is hosted — so the Git hosting
  // field is filled from the repository itself rather than from a guess: the
  // provider comes off the URL's host, and public/private from one anonymous
  // `ls-remote` (a repo that reads without credentials is public; one that
  // refuses is private). Debounced, because the URL arrives keystroke by
  // keystroke, and dropped entirely once the user answers the field themselves.
  //
  // An unreachable or self-hosted host answers "unknown" and the field keeps
  // whatever the source's default put there — private, the safe way to be wrong.
  useEffect(() => {
    const url = hostedUrl.trim();
    setCloneVisibility(null);
    if (!alreadyHosted || gitTypeTouched || !url || !isCloneUrl(url)) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      invoke<string>("git_remote_visibility", { url })
        .then((visibility) => {
          if (cancelled) return;
          setCloneVisibility(visibility);
          if (visibility === "public" || visibility === "private") {
            setGitType(`remote-${visibility}`);
          }
        })
        .catch(() => {});
    }, 700);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [hostedUrl, alreadyHosted, gitTypeTouched]);

  // A picked folder that is already a repository says where it is hosted
  // through its own `origin` (a local-path origin is no host, so it counts as
  // none). Remote projects are skipped: their origin lives on the host.
  useEffect(() => {
    setFolderOrigin(null);
    if (kind !== "import" || isRemoteProject || importSource !== "folder" || !sourceDir) return;
    let cancelled = false;
    invoke<string | null>("git_folder_origin", { sourceDir })
      .then((url) => {
        if (!cancelled) setFolderOrigin(url && isCloneUrl(url) ? url : null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [kind, isRemoteProject, importSource, sourceDir]);

  // …and that origin answers the Git hosting field, as a clone URL does: hosted
  // means private until the visibility probe above says otherwise; no origin
  // means the folder's own default, a local repository.
  useEffect(() => {
    if (kind !== "import" || importSource !== "folder" || gitTypeTouched) return;
    setGitType(folderOrigin ? "remote-private" : "local");
  }, [kind, importSource, folderOrigin, gitTypeTouched]);

  // Probe the fork provider's CLI whenever the resolved provider changes (it
  // moves as the URL is typed). Reset to `null` first so the banner never shows
  // a previous provider's answer while the new one is still being asked.
  useEffect(() => {
    if (!isForkImport || !forkProviderResolved) {
      setForkCliAvailable(null);
      return;
    }
    let cancelled = false;
    setForkCliAvailable(null);
    invoke<boolean>("provider_cli_available", { provider: forkProviderResolved })
      .then((ok) => !cancelled && setForkCliAvailable(ok))
      .catch(() => !cancelled && setForkCliAvailable(false));
    return () => {
      cancelled = true;
    };
  }, [isForkImport, forkProviderResolved]);

  // Probe the publish provider's CLI whenever it changes. Same probe (and same
  // `null`-while-pending discipline) as the fork banner above — `publish_project`
  // shells out to `gh`/`glab`, so a missing one is the difference between a
  // published repo and a project labeled as pushed that never was.
  useEffect(() => {
    if (!publishesAtCreation) {
      setPublishCliAvailable(null);
      return;
    }
    let cancelled = false;
    setPublishCliAvailable(null);
    invoke<boolean>("provider_cli_available", { provider: publishProviderResolved })
      .then((ok) => !cancelled && setPublishCliAvailable(ok))
      .catch(() => !cancelled && setPublishCliAvailable(false));
    return () => {
      cancelled = true;
    };
  }, [publishesAtCreation, publishProviderResolved]);

  // Seed the remote local-mirror parent from the backend default (the
  // `projects-ssh` root) so the picker's default agrees with the backend
  // fallback. Only fills an empty value, so a user edit isn't clobbered.
  useEffect(() => {
    invoke<string>("remote_mirror_root_dir")
      .then((dir) => setMirrorParent((cur) => cur || dir.replace(/\/+$/, "")))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (kind !== "import" || !sourceDir) {
      setScaffoldPreview([]);
      setScaffoldError("");
      return;
    }

    let cancelled = false;
    setScaffoldError("");
    invoke<ScaffoldPreviewItem[]>("preview_project_scaffold", { sourceDir })
      .then((items) => {
        if (cancelled) return;
        setScaffoldPreview(items);
        setScaffoldFillModes((current) => {
          const next: Record<string, string> = {};
          for (const item of items) next[item.path] = current[item.path] ?? "none";
          return next;
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setScaffoldPreview([]);
        setScaffoldError(String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [kind, sourceDir]);

  useEffect(() => {
    setManualValidationConfirmed(false);
  }, [mode, sourceDir]);

  // Is this folder / host path already a project? Asked as the user picks it,
  // so the answer arrives before the rest of the form is filled in — and, for a
  // clone or fork import, before a whole repository is downloaded into a
  // destination the backend is going to refuse. The backend re-runs the same
  // check when it writes; this one is advisory (the list can change underneath).
  //
  // Keyed on the serialized spec rather than on `buildRemoteSpec`, which is a new
  // closure every render and would re-fire the probe on every keystroke.
  const checkedRemoteKey = checkedRemote ? JSON.stringify(checkedRemote) : "";
  useEffect(() => {
    if (!checkedDir && !checkedRemoteKey) {
      setConflict(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      invoke<ProjectConflict | null>("check_project_site", {
        req: {
          directory: checkedDir || null,
          remote: checkedRemoteKey ? JSON.parse(checkedRemoteKey) : null,
        },
      })
        .then((found) => {
          if (!cancelled) setConflict(found ?? null);
        })
        // A backend that doesn't know the command (an older build) must not
        // block the dialog — the write-side gate is the real one.
        .catch(() => {
          if (!cancelled) setConflict(null);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [checkedDir, checkedRemoteKey]);

  // A new project never moves into a folder that is already there — whatever it
  // holds is somebody's, and `create_project` refuses it. Asked as the name is
  // typed so the dialog says so before Create; the backend stays the gate.
  const newFolderToCheck = kind === "new" && !isRemoteProject && !isVmProject ? targetDir : "";
  useEffect(() => {
    if (!newFolderToCheck) {
      setFolderExists(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      invoke<boolean>("project_folder_exists", { directory: newFolderToCheck })
        .then((exists) => {
          if (!cancelled) setFolderExists(exists === true);
        })
        .catch(() => {
          if (!cancelled) setFolderExists(false);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [newFolderToCheck]);

  const chooseFolder = async () => {
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === "string") {
      setSourceDir(picked);
      if (!name.trim()) {
        setName(basename(picked));
      }
    }
  };

  const chooseLocation = async () => {
    const picked = await open({ directory: true, multiple: false, defaultPath: projectsRoot || undefined });
    if (typeof picked === "string") {
      setProjectsRoot(picked.replace(/\/+$/, ""));
      setProjectsRootPicked(true);
    }
  };

  // Pick the LOCAL mirror parent for a remote (SSH) project (mirror of
  // `chooseLocation`, but for the synced working copy rather than a local project).
  const chooseLocalMirrorLocation = async () => {
    const picked = await open({
      directory: true,
      multiple: false,
      defaultPath: mirrorParent || projectsRoot || undefined,
    });
    if (typeof picked === "string") {
      setMirrorParent(picked.replace(/\/+$/, ""));
    }
  };

  // Commit the currently-browsed remote folder. On import with an empty name,
  // default the name to the chosen folder's last segment.
  const useThisRemoteFolder = () => {
    const chosen = remoteBrowsePath || "/";
    setRemoteChosenPath(chosen);
    if (kind === "import" && !name.trim()) {
      const segs = chosen.split("/").filter(Boolean);
      if (segs.length) setName(segs[segs.length - 1]);
    }
    // Persist the committed folder against this host now (not only at submit),
    // so it's offered in the "Recently used…" lists for the next SSH project on
    // the same remote — even if this dialog is later cancelled.
    rememberChosenPath(chosen);
    // Committing the folder is the natural end of the browse step.
    setStep("details");
  };

  // The fill agents are cloud CLIs: a Local models only project opens none.
  const selectedScaffoldAgentFills = () => {
    if (localOnly) return new Map<string, string[]>();
    return collectScaffoldAgentFills(scaffoldPreview, scaffoldFillModes, defaultAgentCmd);
  };

  const selectedDescriptionAgent = () => {
    if (localOnly || !AGENT_SCAFFOLD_FILL_MODES.has(descriptionFillMode)) return "";
    const agent = agentForScaffoldFillMode(descriptionFillMode, defaultAgentCmd);
    return TERMINAL_OPTIONS.includes(agent) ? agent : "claude";
  };

  const openScaffoldAgentTabs = async (project: ProjectEntry, filesByAgent: Map<string, string[]>) => {
    if (filesByAgent.size === 0) return;
    const projectCwd = resolveProjectDirectory(project);
    if (!projectCwd) return;

    const tabsStore = useTabsStore.getState();
    tabsStore.setScope(project.id);
    for (const [cmd, files] of filesByAgent) {
      const promptPath = `${NAMES.projectDir}/scaffold-fill-${cmd.replace(/[^a-z0-9_-]/gi, "-")}.md`;
      await invoke("write_project_file", {
        projectDir: projectCwd,
        relPath: promptPath,
        content: buildScaffoldFillPrompt(files),
      });
      tabsStore.addTab({
        label: `Fill scaffolds (${cmd})`,
        cmd,
        args: [],
        env: {},
        initialInput: `Read ${promptPath} and complete the scaffold filling task described there.`,
        cwd: projectCwd,
        kind: cmdToKind(cmd),
      });
    }
  };

  const openDescriptionAgentTab = async (project: ProjectEntry, cmd: string) => {
    if (!cmd) return;
    const projectCwd = resolveProjectDirectory(project);
    if (!projectCwd) return;

    const promptPath = `${NAMES.projectDir}/project-description-${cmd.replace(/[^a-z0-9_-]/gi, "-")}.md`;
    await invoke("write_project_file", {
      projectDir: projectCwd,
      relPath: promptPath,
      content: buildDescriptionFillPrompt(project.name),
    });
    const tabsStore = useTabsStore.getState();
    tabsStore.setScope(project.id);
    tabsStore.addTab({
      label: `Fill description (${cmd})`,
      cmd,
      args: [],
      env: {},
      initialInput: `Read ${promptPath} and complete the project description task described there.`,
      cwd: projectCwd,
      kind: cmdToKind(cmd),
    });
  };

  /** Activate the project this one would have collided with, and close. The
   *  dialog's whole job was to get the user into a project; when it turns out to
   *  exist already, opening it is the thing they actually wanted. */
  const openExisting = async (found: ProjectConflict) => {
    await useProjectsStore.getState().setActive(found.id);
    onClose();
  };

  /** The host of a clone URL, for the egress proxy's temporary allow —
   *  https/ssh-scheme URLs parse, scp-style `git@host:path` is matched. */
  const cloneUrlHost = (url: string): string => {
    try {
      return new URL(url).hostname;
    } catch {
      const m = url.trim().match(/^[^@\s]+@([^:\s]+):/);
      return m ? m[1] : "";
    }
  };

  /** The tags picked here, written once the project is in the store. A write
   *  that fails costs the tags only, never the project: said in a toast. */
  const applyTags = async (project: ProjectEntry) => {
    if (tags.length === 0) return;
    try {
      await useProjectsStore.getState().setProjectCategories(project.id, tags);
    } catch (err) {
      useProjectsStore.setState({ switchToast: t("projectDialog.tagsFailed", { error: String(err) }) });
    }
  };

  /** VM-tier creation (`docs/vm_projects_plan.md`): create (the backend
   *  synthesizes the loopback RemoteSpec; no mirror, no lockstep), boot, and
   *  for a clone run it **inside** the VM through a temporary proxy allow —
   *  the untrusted bytes never land on the host. */
  const submitVmProject = async () => {
    const project = await invoke<ProjectEntry>("create_project", {
      req: {
        name,
        directory: "",
        description,
        gitType,
        gitProvider: originProvider || undefined,
        skipScaffold,
        vm: { enabled: true },
      },
    });
    setBootingVm(true);
    try {
      await invoke("vm_boot", { projectId: project.id });
    } finally {
      setBootingVm(false);
    }
    await onProject(project);
    await applyTags(project);
    setDraftUsed(true);
    if (isCloneImport && repoUrl.trim()) {
      const host = cloneUrlHost(repoUrl);
      if (host) {
        // Best-effort: under Open egress there may be no proxy to widen.
        await invoke("vm_allow_temporarily", { projectId: project.id, host }).catch(() => {});
      }
      // House convention: the clone is a visible one-click tab, not a hidden
      // backend call — and this tab runs in the VM (the project is remote, so
      // the spawn wraps over ssh into /home/tabtivity/project).
      const tabsStore = useTabsStore.getState();
      tabsStore.setScope(project.id);
      tabsStore.addTab({
        label: t("projectDialog.cloneIntoVmTab"),
        cmd: "git",
        args: ["clone", "--progress", repoUrl.trim(), "."],
        env: {},
        cwd: "",
        kind: "shell",
      });
    }
    onClose();
  };

  /** Create the hosted repository and push the project's first commit to it —
   *  the thing "Push to GitHub/GitLab · private/public" says it does.
   *
   *  Runs the very same `publish_project` the pill's Publish… window drives, so
   *  the create+wire+push and the recorded push target can never disagree about
   *  what happened. `publishFrom: "local"` is the only meaningful side here:
   *  `publishesAtCreation` already excludes the work-remote case.
   *
   *  A failure is *not* fatal to the creation — the project exists, with its
   *  local repo and its scaffold commit. It is reported in the dialog (which
   *  stays open) and the button retries the publish alone. */
  const publishCreated = async (created: ProjectEntry): Promise<boolean> => {
    setPublishing(true);
    try {
      await useProjectsStore
        .getState()
        .publishProject(
          created.id,
          publishProviderResolved,
          gitType === "remote-public" ? "public" : "private",
          "local",
        );
      setPendingPublish(null);
      return true;
    } catch (err) {
      setPendingPublish(created);
      setError(t("projectDialog.publishFailed", { error: String(err) }));
      return false;
    } finally {
      setPublishing(false);
    }
  };

  /** A remote-only New's host half (F2): the folder exists empty on the host
   *  (`create_project` made it), and nothing local scaffolds it. Await the first
   *  pooled connect, then `remote_project_init_host` writes the scaffold and runs
   *  `git init` there — and only then open the description agent tab, which runs
   *  on the host and edits what the init just wrote.
   *
   *  A failure leaves the created project as it is and the dialog open on the
   *  error; the button then retries this setup alone (no second create). */
  const setUpHostFolder = async (project: ProjectEntry, descriptionAgent: string): Promise<boolean> => {
    setInitializing(true);
    try {
      const connectError = await connectCreatedRemoteProject(project.id, remote.remotePassword);
      if (connectError) throw connectError;
      const report = await invoke<HostInitReport>("remote_project_init_host", {
        projectId: project.id,
        scaffold: !skipScaffold,
        git: gitType !== "none",
      });
      // A host without git downgrades the project to "no git" in both copies;
      // the store learns it here rather than at the next reload.
      if (report.gitType !== project.git_type) {
        useProjectsStore.setState((state) => ({
          projects: state.projects.map((p) =>
            p.id === project.id
              ? { ...p, git_type: report.gitType, git_provider: report.gitType === "none" ? undefined : p.git_provider }
              : p,
          ),
        }));
      }
      setPendingInit(null);
    } catch (err) {
      setPendingInit({ project, descriptionAgent });
      setError(t("projectDialog.initHostFailed", { error: String(err) }));
      return false;
    } finally {
      setInitializing(false);
    }
    await openDescriptionAgentTab(project, descriptionAgent);
    return true;
  };

  /** A clone into a remote-only project: the repository is cloned on the host,
   *  in one visible shell tab (house rule: a one-click visible tab, never a
   *  hidden call), into the empty folder `create_project` made. The host init
   *  is never called — the clone brings its own repository. */
  const openHostCloneTab = async (project: ProjectEntry) => {
    // The tab spawns over the project's pooled connection; a failed connect
    // still opens it, on the pane's own Connect hold.
    await connectCreatedRemoteProject(project.id, remote.remotePassword);
    const tabsStore = useTabsStore.getState();
    tabsStore.setScope(project.id);
    tabsStore.addTab({
      label: t("projectDialog.cloneOnHostTab"),
      cmd: "git",
      args: ["clone", "--progress", repoUrl.trim(), "."],
      env: {},
      cwd: "",
      kind: "shell",
    });
  };

  const submit = async () => {
    setError("");
    setBusy(true);
    try {
      // A previous attempt got as far as creating the project and only the
      // publish failed: retry that half by itself.
      if (pendingPublish) {
        if (await publishCreated(pendingPublish)) onClose();
        return;
      }
      // …or only the host setup of a remote-only project did.
      if (pendingInit) {
        if (await setUpHostFolder(pendingInit.project, pendingInit.descriptionAgent)) onClose();
        return;
      }
      if (isVmProject) {
        await submitVmProject();
        return;
      }
      // Remote scaffold filling runs over the local mount; for v1 we skip the
      // local-disk-only scaffold-fill agent tabs on import when remote.
      const scaffoldAgentFills =
        kind === "import" && !isRemoteProject && !skipScaffold
          ? selectedScaffoldAgentFills()
          : new Map<string, string[]>();
      const descriptionAgent = selectedDescriptionAgent();
      const builtSpec = projectRemoteSpec();
      // D14: the remote-only auto-connect card rides the spec as `auto_connect`.
      const remoteSpec = builtSpec && autoConnect ? { ...builtSpec, auto_connect: true } : builtSpec;
      const willOpenAgentTabs =
        !hostClone && (scaffoldAgentFills.size > 0 || descriptionAgent !== "");
      const steps: SubmitStep[] = [
        ...(isCloneImport && !hostClone ? (["clone"] as const) : []),
        "register",
        ...(localOnly ? (["privacy"] as const) : []),
        ...(runInContainer ? (["container"] as const) : []),
        ...(ws.workspace ? (["workspace"] as const) : []),
        ...(remoteOnly && kind === "new" ? (["hostSetup"] as const) : []),
        ...(willOpenAgentTabs ? (["agents"] as const) : []),
        ...(publishesAtCreation && !hostClone && !(remoteOnly && kind === "new")
          ? (["publish"] as const)
          : []),
      ];
      const enterStep = (s: SubmitStep) => {
        const now = Date.now();
        setProgressNow(now);
        setProgress({ steps, current: steps.indexOf(s), since: now });
      };
      enterStep(steps[0]);
      // Clone first, then import the resulting directory in place: the clone owns
      // getting the files onto the disk, `import_project` owns registering them.
      // A failed clone throws here, so nothing is registered for a tree that
      // isn't there.
      let clonedDir = "";
      if (isCloneImport && !hostClone) {
        setCloning(true);
        try {
          clonedDir = isForkImport
            ? // The fork is created first, then *it* is cloned — so the project
              // ends up on a repository the user can push to, with the original
              // wired as `upstream` by the backend.
              (
                await invoke<{ dir: string }>("git_fork_clone", {
                  url: repoUrl.trim(),
                  dest: targetDir,
                  provider: forkProvider || null,
                })
              ).dir
            : await invoke<string>("git_clone", {
                url: repoUrl.trim(),
                dest: targetDir,
              });
        } finally {
          setCloning(false);
        }
      }
      enterStep("register");
      // A host clone is *created* (the backend makes `<browsed>/<name>` empty on
      // the host and inits nothing), then cloned into by a host tab below.
      const project =
        kind === "new" || hostClone
          ? await invoke<ProjectEntry>("create_project", {
              req: {
                name,
                directory: targetDir,
                description,
                gitType,
                gitProvider: hostClone ? originProvider || undefined : undefined,
                skipScaffold,
                remote: remoteSpec,
                remoteOnly: remoteOnly || undefined,
                // Remote with a local copy only: the chosen local mirror parent.
                mirrorParent: isRemoteProject && !remoteOnly ? mirrorParent : undefined,
              },
            })
          : await invoke<ProjectEntry>("import_project", {
              req: {
                // Backend ignores sourceDir for remote but the field is required;
                // pass the (browsed or typed) remote path as a stand-in. A clone
                // registers the directory it just landed in.
                sourceDir: isRemoteProject
                  ? remoteChosenPath
                  : isCloneImport
                    ? clonedDir
                    : sourceDir,
                name,
                description,
                gitType,
                // The clone URL's own host, so the project is badged by where it
                // actually came from rather than by an `origin` sniff later.
                gitProvider: originProvider || undefined,
                mode: isRemoteProject || isCloneImport ? "keep" : mode,
                // No cloud fill agent in a Local models only project (the picker
                // hides them; a pick made before the switch went on is dropped).
                scaffoldFillModes: localOnly
                  ? Object.fromEntries(
                      Object.entries(scaffoldFillModes).filter(([, m]) => !AGENT_SCAFFOLD_FILL_MODES.has(m)),
                    )
                  : scaffoldFillModes,
                manualValidationConfirmed,
                skipScaffold,
                remote: remoteSpec,
                remoteOnly: remoteOnly || undefined,
                // Remote with a local copy only: the chosen local mirror parent.
                mirrorParent: isRemoteProject && !remoteOnly ? mirrorParent : undefined,
              },
            });
      // Turn the container on before the project reaches the store, so activation
      // (which warms the container up) already sees the flag and the pill's menu
      // renders it ticked. Advisory: a project that failed to become contained is
      // still a created project, and the toggle is one right-click away.
      let created = project;
      // Before the project reaches the store, so no tab of it can open on a cloud
      // model first. A refusal (an Ollama not on this machine, a project inside
      // the folder) leaves a created project without the setting: said below.
      let privacyError: string | null = null;
      if (localOnly) {
        enterStep("privacy");
        try {
          const change = await invoke<AgentPrivacyChange>("set_project_agent_privacy", {
            projectId: project.id,
            localModelsOnly: true,
            cutNetwork: false,
          });
          created = {
            ...project,
            agent_privacy: { local_models_only: change.local_models_only, cut_network: change.cut_network },
          };
        } catch (e) {
          privacyError = String(e);
        }
      }
      if (runInContainer) {
        enterStep("container");
        try {
          let outcome = await invoke<SandboxToggleOutcome>("set_project_sandbox", {
            projectId: project.id,
            enabled: true,
            sourceDecision: null,
          });
          if (outcome.outcome === "needs_confirmation") {
            // O#143: the repo declares its own Dockerfile/devcontainer image —
            // never adopted silently, since `docker build` runs it as root.
            const { source } = outcome;
            const adopt = await confirmAction({
              title: t("scaffold.adoptTitle"),
              body: describeDetectedSpecSource(source),
            });
            outcome = await invoke<SandboxToggleOutcome>("set_project_sandbox", {
              projectId: project.id,
              enabled: true,
              sourceDecision: { hash: source.hash, adopt },
            });
          }
          const spec = outcome.outcome === "applied" ? outcome.spec : undefined;
          // From `created`, not `project`: the privacy step above already put
          // `agent_privacy` on it, and the store must get both.
          created = spec ? { ...created, sandbox: spec } : created;
          // Same preflight the pill's toggle runs: a missing image becomes a
          // one-click build in a fresh tab rather than an error at the first
          // spawn (house convention — never a copy-it-yourself message).
          const pf = await invoke<{ status: string; image: string; build_command: string | null }>(
            "sandbox_preflight",
            { projectId: project.id },
          );
          if (pf.status === "image_missing" && pf.build_command) {
            runInstallInTab(`container image ${pf.image}`, pf.build_command, containerBuildShell());
          }
        } catch {
          // Docker missing/down surfaces at the first tab spawn; not worth
          // failing a project creation that otherwise succeeded.
        }
      }
      // Before the project reaches the store, so the entry carries its workspace
      // (the expiry banner). Advisory like the container: said below.
      let workspaceErrors: string[] = [];
      if (ws.workspace) {
        enterStep("workspace");
        const set = await ws.finish(created);
        workspaceErrors = set.errors;
        if (set.hpc) created = { ...created, hpc: set.hpc };
      }
      if (isRemoteProject) {
        rememberChosenPath();
      }
      await onProject(created);
      await applyTags(created);
      setDraftUsed(true);
      if (privacyError) {
        await showMessage({
          title: t("projectDialog.localOnlyFailedTitle"),
          body: t("projectDialog.localOnlyFailed", { name: created.name, error: privacyError }),
          error: true,
        });
      }
      if (workspaceErrors.length > 0) {
        await showMessage({
          title: t("hpcWorkspace.setupFailedTitle"),
          body: t("hpcWorkspace.setupFailed", { name: created.name, error: workspaceErrors.join("\n") }),
          error: true,
        });
      }
      if (remoteOnly && kind === "new") {
        enterStep("hostSetup");
        if (await setUpHostFolder(created, descriptionAgent)) onClose();
        return;
      }
      if (hostClone) {
        await openHostCloneTab(created);
        onClose();
        return;
      }
      // The new project's first pooled connect, carrying how this dialog signed in:
      // the typed password, or `viaLogin` when it rides the login terminal's master —
      // never a bare credential-less connect the backend would read as key auth.
      if (isRemoteProject) void connectCreatedRemoteProject(created.id, remote.remotePassword);
      if (willOpenAgentTabs) enterStep("agents");
      await openScaffoldAgentTabs(created, scaffoldAgentFills);
      await openDescriptionAgentTab(created, descriptionAgent);
      // Last, because it is the one step that can fail with the project already
      // made: everything above has to have happened either way.
      if (publishesAtCreation) enterStep("publish");
      if (publishesAtCreation && !(await publishCreated(created))) return;
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const canSubmit =
    // Publishing runs the provider's CLI; without it the publish half of the
    // creation cannot happen (and this dropdown promised it would).
    !needsPublishCliInstall &&
    // Only the publish is left to do — the create-time checks below have all
    // already been passed once, and half of them no longer describe anything
    // this click will do.
    (pendingPublish !== null ||
    pendingInit !== null ||
    // The folder / host path is already a project. Blocked here so a clone never
    // downloads a repository the backend is going to refuse; the backend's own
    // check stays the gate, since this one can be answering a stale list.
    !conflict &&
    // Created now, the project would land outside the workspace being made for it.
    !ws.allocating &&
    // A new project's folder already exists; the backend would refuse it.
    !(folderExists && newFolderToCheck !== "") &&
    // "Push to GitHub/GitLab" requires a Tabtivity connection first — block submit
    // until a token is saved (the notice above links to Settings → Git Hosting).
    !needsGitConnection &&
    // git must be installed before a git-backed project (or a clone import) is
    // created — otherwise `git init`/`git clone` would silently fail underneath.
    !needsGitInstall &&
    // A fork is made by the provider's CLI, so it must be installed, and we must
    // know *which* provider (a self-hosted host names neither).
    !needsForkCliInstall &&
    (!isForkImport || forkProviderResolved !== "") &&
    (isVmProject
      ? // VM tier: the tree lives inside the guest, so no local folder and no
        // mirror are needed — a name (and for a clone, a plausible URL) is all.
        Boolean(
          name.trim() && safeName && !bootingVm && (!isCloneImport || isCloneUrl(repoUrl)),
        )
      : isRemoteProject
      ? // Remote mode: ready (live session when headless, typed path otherwise)
        // and has a remote folder.
        !remoteReady
        ? false
        : kind === "new"
          ? Boolean(
              name.trim() && safeName && hostFolderName && !hostFolderProblem && remoteChosenPath &&
                (remoteOnly || mirrorParent.trim()),
            )
          : hostClone
            ? Boolean(
                name.trim() && safeName && hostFolderName && !hostFolderProblem && remoteChosenPath &&
                  isCloneUrl(repoUrl),
              )
            : Boolean(name.trim() && remoteChosenPath && (remoteOnly || mirrorParent.trim()))
      : kind === "new"
        ? Boolean(name.trim() && targetDir && safeName)
        : isCloneImport
          ? // A clone needs a plausible URL and somewhere to land; it has no
            // source folder and no copy/move decision to validate.
            Boolean(name.trim() && safeName && targetDir && isCloneUrl(repoUrl))
          : Boolean(
              name.trim() &&
              sourceDir &&
              (mode === "keep" || safeName) &&
              (mode === "keep" || manualValidationConfirmed),
            )));

  const missingFillableScaffoldCount = scaffoldPreview.filter((item) => !item.exists && item.kind === "file").length;

  const applyScaffoldFillAll = (fillMode: string) => {
    setScaffoldFillModes((current) => {
      const next = { ...current };
      for (const item of scaffoldPreview) {
        if (!item.exists && item.kind === "file") next[item.path] = fillMode;
      }
      return next;
    });
  };

  // Resolved here rather than in `scaffold.ts` so the dropdown re-renders when
  // the language changes.
  const fillOptions = SCAFFOLD_FILL_OPTIONS
    .filter((o) => !localOnly || !AGENT_SCAFFOLD_FILL_MODES.has(o.value))
    .map((o) => ({ value: o.value, label: t(o.labelKey) }));

  // Switching Local models only on drops the cloud fill agents already picked.
  const toggleLocalModelsOnly = (on: boolean) => {
    setLocalModelsOnly(on);
    if (!on) return;
    if (AGENT_SCAFFOLD_FILL_MODES.has(descriptionFillMode)) setDescriptionFillMode("manual");
    setScaffoldFillModes((current) =>
      Object.fromEntries(
        Object.entries(current).map(([path, mode]) => [path, AGENT_SCAFFOLD_FILL_MODES.has(mode) ? "none" : mode]),
      ),
    );
  };

  const scaffoldStatusText = (item: ScaffoldPreviewItem) => {
    if (item.path === ".git")
      return t(item.exists ? "projectDialog.scaffoldAlreadyThere" : "projectDialog.scaffoldMissing");
    const base = t(
      item.exists ? "projectDialog.scaffoldKept" : "projectDialog.scaffoldWillBeAdded",
    );
    return AGENT_POINTER_DOCS.has(item.path)
      ? t("projectDialog.scaffoldPointsAtAgents", { base })
      : base;
  };

  const stepLabel = (s: SubmitStep): string => {
    switch (s) {
      case "clone":
        return t(isForkImport ? "projectDialog.stepFork" : "projectDialog.stepClone");
      case "register":
        return t(kind === "new" ? "projectDialog.stepCreate" : "projectDialog.stepRegister");
      case "privacy":
        return t("projectDialog.stepPrivacy");
      case "container":
        return t("projectDialog.stepContainer");
      case "workspace":
        return t("projectDialog.stepWorkspace");
      case "hostSetup":
        return t("projectDialog.stepHostSetup");
      case "agents":
        return t("projectDialog.stepAgents");
      case "publish":
        return t("projectDialog.stepPublish");
    }
  };

  // What the backend does inside one step, so a slow one says why. Mirrors
  // `import_project`/`create_project`: a folder with no `.git` gets `git init`
  // plus a commit of everything the `.gitignore` lets through (unless scaffolding
  // is skipped), which is the slow part on a big tree.
  const stepDetail = (s: SubmitStep): string => {
    if (s === "clone") return targetDir ? t("projectDialog.stepDetailCloneInto", { path: targetDir }) : "";
    if (s === "container") return t("projectDialog.stepDetailContainer");
    if (s !== "register") return "";
    const wantsGit = gitType !== "none";
    const parts: string[] = [];
    if (isRemoteProject) {
      if (wantsGit) parts.push(t("projectDialog.stepDetailRemoteGit"));
    } else if (kind === "new") {
      parts.push(t("projectDialog.stepDetailCreateFolder"));
      if (!skipScaffold) parts.push(t("projectDialog.stepDetailStarterFiles"));
      if (wantsGit) parts.push(t("projectDialog.stepDetailGitInit"));
    } else {
      if (!isCloneImport && mode === "copy") parts.push(t("projectDialog.stepDetailCopy"));
      if (!isCloneImport && mode === "move") parts.push(t("projectDialog.stepDetailMove"));
      if (!skipScaffold && missingFillableScaffoldCount > 0)
        parts.push(t("projectDialog.stepDetailMissingFiles"));
      const gitMissing =
        !isCloneImport && scaffoldPreview.some((i) => i.path === ".git" && !i.exists);
      if (wantsGit && gitMissing)
        parts.push(
          t(skipScaffold ? "projectDialog.stepDetailGitInit" : "projectDialog.stepDetailGitCommitAll"),
        );
    }
    parts.push(t("projectDialog.stepDetailProjectJson"));
    return parts.join(" · ");
  };

  const formatElapsed = (ms: number): string => {
    const total = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return m > 0
      ? t("projectDialog.stepElapsedMinutes", { m: String(m), s: String(s).padStart(2, "0") })
      : t("projectDialog.stepElapsedSeconds", { s: String(s) });
  };

  // The shared project name + description fields, placed first in a remote
  // project's Details step and after the location in a local project's form.
  const nameError = pendingPublish || pendingInit ? "" : !name.trim() ? t("projectDialog.nameRequired")
    : !safeName && (isVmProject || kind === "new" || isCloneImport || (!isRemoteProject && mode !== "keep"))
      ? t("projectDialog.nameInvalid") : "";
  const urlError = !pendingPublish && !pendingInit && isCloneImport && !isCloneUrl(repoUrl) ? t("projectDialog.urlRequired") : "";

  const nameField = (
    <label>
      {t("projectDialog.projectNameLabel")}
      <input
        // A clone starts at the URL field (which pre-fills this one), so the
        // focus belongs there — two autoFocus inputs would fight over it.
        autoFocus={!isCloneImport}
        value={name}
        aria-invalid={!!nameError}
        aria-describedby={nameError ? "project-name-error" : undefined}
        placeholder="my-project"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && canSubmit && !busy) void submit();
        }}
      />
      {nameError && <span id="project-name-error" className="ssh-optional-hint">{nameError}</span>}
    </label>
  );

  // The folder a remote New / host clone makes on the host. It follows the
  // project name until edited; typing the name's own folder spelling back
  // makes it follow again.
  const hostFolderError = hostFolderProblem
    ? t(hostFolderProblem === "required" ? "projectDialog.hostFolderRequired" : "projectDialog.hostFolderInvalid")
    : "";
  const hostFolderField = (
    <label>
      <span>
        {t("projectDialog.hostFolderLabel")} <UntestedTag id="projectDialog.hostFolder" />
      </span>
      <input
        value={hostFolder ?? safeName}
        aria-invalid={!!hostFolderError}
        aria-describedby={hostFolderError ? "project-hostFolder-error" : undefined}
        placeholder={safeName || undefined}
        spellCheck={false}
        onChange={(e) => setHostFolder(e.target.value === safeName ? null : e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && canSubmit && !busy) void submit();
        }}
      />
      {hostFolderError ? (
        <span id="project-hostFolder-error" className="ssh-optional-hint">{hostFolderError}</span>
      ) : (
        <span className="ssh-optional-hint">{t("projectDialog.hostFolderHint")}</span>
      )}
    </label>
  );

  const descriptionField = (
    <label className="project-description-field">
      <div className="project-description-header">
        <span>{t("projectDialog.descriptionLabel")}</span>
        <Dropdown
          title={t("projectDialog.descFillModeTitle")}
          value={descriptionFillMode}
          onChange={setDescriptionFillMode}
          options={[
            { value: "manual", label: t("projectDialog.fillModeManual") },
            ...(localOnly
              ? []
              : [
                  { value: "agent_choice", label: t("projectDialog.fillModeAgentChoice") },
                  { value: "claude", label: "Claude" },
                  { value: "codex", label: "Codex" },
                  { value: "gemini", label: "Gemini" },
                  { value: "vibe", label: "Mistral" },
                ]),
          ]}
        />
      </div>
      <textarea
        value={description}
        placeholder={t("projectDialog.descriptionPlaceholder")}
        rows={3}
        onChange={(e) => setDescription(e.target.value)}
      />
    </label>
  );

  const tagsField = (
    <div className="project-tags-field">
      <span>
        {t("projectDialog.tagsLabel")} <UntestedTag id="tags.newProject" />
      </span>
      <TagChipsField value={tags} onChange={setTags} />
    </div>
  );

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) dismissUnlessBusy(); }}>
      <div ref={modalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="project-dialog-title" className="project-dialog dialog-framed" onMouseDown={(e) => e.stopPropagation()}>
        <div className="settings-title-row">
          <h2 id="project-dialog-title">{kind === "new" ? t("projectDialog.titleNew") : t("projectDialog.titleImport")} <UntestedTag id="desktop.projectForms" /></h2>
          <button type="button" className="dialog-close-btn" aria-label={t("common.close")} onClick={onClose}><CloseIcon /></button>
        </div>
        <div className="dialog-scroll">
        <h3 className="project-form-heading">{t("projectDialog.groupLocation")}</h3>

        <label className={`toggle-card${isRemoteProject ? " is-on" : ""}`}>
          <span className="toggle-card-body">
            <span className="toggle-card-title">{t("projectDialog.remoteToggleTitle")} <UntestedTag id="projectDialog.remoteToggleTitle" /></span>
            <span className="toggle-card-desc">
              {t("projectDialog.remoteToggleDesc")}
            </span>
          </span>
          <span className="eld-switch">
            <input
              type="checkbox"
              checked={isRemoteProject}
              onChange={(e) => toggleRemoteProject(e.target.checked)}
            />
            <span className="eld-switch-track" aria-hidden="true" />
          </span>
        </label>

        {/* D12/D13: under the Remote card, on by default. Off = a remote-only
            project, chosen here once (converting later is the pill's job). */}
        {isRemoteProject && (
          <label className={`toggle-card${keepLocalCopy ? " is-on" : ""}`}>
            <span className="toggle-card-body">
              <span className="toggle-card-title">{t("projectDialog.keepLocalCopyTitle")} <UntestedTag id="projectDialog.keepLocalCopyTitle" /></span>
              <span className="toggle-card-desc">{t("projectDialog.keepLocalCopyDesc")}</span>
            </span>
            <span className="eld-switch">
              <input
                type="checkbox"
                checked={keepLocalCopy}
                onChange={(e) => {
                  setKeepLocalCopy(e.target.checked);
                  // A fork is created and cloned on this machine; the host-only
                  // import sources are a folder and a plain clone.
                  if (!e.target.checked && importSource === "fork") setImportSource("git");
                }}
              />
              <span className="eld-switch-track" aria-hidden="true" />
            </span>
          </label>
        )}

        <RemoteProjectSection
          kind={kind}
          hostFolder={remoteJoinsName ? hostFolderName : null}
          onClose={onClose}
          onUseThisFolder={useThisRemoteFolder}
          remote={remote}
        />

        {showDetails && (
        <>
        {/* A remote project's name fields live in the Details step, so Connect and
            Browse show only what they ask. One with a local copy also needs a LOCAL
            location (its synced mirror). The project name is shared: it's the leaf
            of both `<local location>/<name>` and `<remote path>/<name>`. */}
        {isRemoteProject && (
          <>
            {remoteOnly ? (
              <>
                <div className="project-dialog-path">{t("projectDialog.remoteOnlyHint")}</div>
                {/* D9: allowed on a tagged cluster host, but said up front. */}
                {hostIsHpc && (
                  <div className="project-dialog-path">{t("projectDialog.remoteOnlyHpcWarning")}</div>
                )}
              </>
            ) : (
            <label>
              {t("projectDialog.localLocationLabel")}
              <div className="folder-picker-row">
                <span title={mirrorParent}>{mirrorParent || t("projectDialog.noFolderSelected")}</span>
                <button type="button" aria-describedby={!mirrorParent && !isVmProject && !pendingPublish ? "project-mirrorParent-error" : undefined} onClick={chooseLocalMirrorLocation}>{t("projectDialog.browseBtn")}</button>
              </div>
              {!mirrorParent && !isVmProject && !pendingPublish && <span id="project-mirrorParent-error" className="ssh-optional-hint">{t("projectDialog.folderRequired")}</span>}

              <span className="ssh-optional-hint">
                {t("projectDialog.localMirrorHint", { name: safeName || "<name>" })}
              </span>
            </label>
            )}
            {nameField}
            {remoteJoinsName && hostFolderField}
            {descriptionField}
            {tagsField}
            {ws.available && !pendingInit && !pendingPublish && (
              <>
                <h3 className="project-form-heading">
                  {t("hpcWorkspace.sectionTitle")} <UntestedTag id="projectDialog.hpcWorkspace" />
                </h3>
                <HpcWorkspaceFields
                  ws={ws}
                  browsedPath={remoteChosenPath}
                  remoteOnly={remoteOnly}
                  disabled={busy}
                />
                {ws.workspace && <HpcWorkspaceExtras ws={ws} disabled={busy} />}
              </>
            )}
          </>
        )}

        {kind === "import" && (!isRemoteProject || remoteOnly) && (
          <label>
            {t("projectDialog.importFromLabel")}
            <Dropdown
              className="dropdown-block"
              value={importSource}
              onChange={(v) => changeImportSource(v as ImportSource)}
              options={[
                { value: "folder", label: t("projectDialog.importFolderOpt") },
                { value: "git", label: t("projectDialog.importGitOpt") },
                // A fork is made and cloned on this machine: not for a host-only project.
                ...(isRemoteProject
                  ? []
                  : [{ value: "fork", label: t("projectDialog.importForkOpt") }]),
              ]}
            />
          </label>
        )}

        {kind === "import" && !isRemoteProject && importSource === "folder" && (
          <label>
            {t("projectDialog.sourceFolderLabel")}
            <div className="folder-picker-row">
              <span title={sourceDir}>{sourceDir || t("projectDialog.noFolderSelected")}</span>
              <button type="button" aria-describedby={!sourceDir && !isVmProject && !pendingPublish ? "project-sourceDir-error" : undefined} onClick={chooseFolder}>{t("projectDialog.browseBtn")}</button>
            </div>
              {!sourceDir && !isVmProject && !pendingPublish && <span id="project-sourceDir-error" className="ssh-optional-hint">{t("projectDialog.folderRequired")}</span>}

          </label>
        )}

        {isCloneImport && (
          <label>
            {isForkImport ? t("projectDialog.repoToForkLabel") : t("projectDialog.repoUrlLabel")}
            <input
              autoFocus
              value={repoUrl}
              aria-invalid={!!urlError}
              aria-describedby={urlError ? "project-url-error" : undefined}
              placeholder="https://github.com/owner/repo.git"
              onChange={(e) => setRepoUrlAndName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canSubmit && !busy) void submit();
              }}
            />
            {urlError && <span id="project-url-error" className="ssh-optional-hint">{urlError}</span>}
            <span className="ssh-optional-hint">
              {hostClone ? (
                <>
                  {t("projectDialog.cloneOnHostHint")} <UntestedTag id="projectDialog.cloneOnHostTab" />
                </>
              ) : isForkImport ? (
                <>
                  {t("projectDialog.forkHintPre")}{" "}
                  <code>upstream</code> {t("projectDialog.forkHintMid")}{forkCli?.bin ?? "gh / glab"}{t("projectDialog.forkHintPost")}{" "}
                  <UntestedTag id="projectDialog.1" />
                </>
              ) : gitConnected ? (
                t("projectDialog.cloneHintPrivateConnected")
              ) : (
                t("projectDialog.cloneHintPublicOnly")
              )}
            </span>
          </label>
        )}

        {isForkImport && (
          <label>
            {t("projectDialog.hostTypeLabel")}
            <Dropdown
              className="dropdown-block"
              value={forkProvider}
              onChange={setForkProvider}
              options={[
                {
                  value: "",
                  label: forkProviderResolved
                    ? t("projectDialog.detectFromUrlWithProvider", { provider: forkProviderResolved === "github" ? "GitHub" : "GitLab" })
                    : t("projectDialog.detectFromUrl"),
                },
                { value: "github", label: "GitHub" },
                { value: "gitlab", label: "GitLab" },
              ]}
            />
            {!forkProviderResolved && (
              <span className="ssh-optional-hint">
                {t("projectDialog.hostTypeHint")}
              </span>
            )}
          </label>
        )}

        {needsForkCliInstall && forkCli && (
          <div className="tex-install-banner" role="status">
            <span className="tex-install-banner-text">
              {t("projectDialog.forkCliMissingPre")} <code>{forkCli.bin}</code> {t("projectDialog.forkCliMissingMid1")}{" "}
              <code>{forkCli.bin} auth login</code>{t("projectDialog.forkCliMissingPost")}{" "}
              {forkProviderResolved === "github" ? "GitHub" : "GitLab"}.
            </span>
            <code className="ollama-install-cmd">{forkCli.cmd}</code>
            <button
              type="button"
              className="ollama-action-btn primary"
              title={t("projectDialog.runInTerminalTitle")}
              onClick={() =>
                runInstallInTab(
                  t("projectDialog.installBinLabel", { bin: forkCli.bin }),
                  forkCli.cmd,
                  IS_HOST_WINDOWS ? "default" : "bash",
                )
              }
            >
              {t("projectDialog.runInTerminalBtn")}
            </button>
          </div>
        )}

        {(kind === "new" || isCloneImport) && !isRemoteProject && (
          <label>
            {t("projectDialog.locationLabel")}
            <div className="folder-picker-row">
              <span title={projectsRoot}>{projectsRoot || t("projectDialog.noFolderSelected")}</span>
              <button type="button" aria-describedby={!projectsRoot && !isVmProject && !pendingPublish ? "project-projectsRoot-error" : undefined} onClick={chooseLocation}>{t("projectDialog.browseBtn")}</button>
            </div>
              {!projectsRoot && !isVmProject && !pendingPublish && <span id="project-projectsRoot-error" className="ssh-optional-hint">{t("projectDialog.folderRequired")}</span>}

            {isCloneImport && (
              <span className="ssh-optional-hint">
                {isForkImport ? t("projectDialog.cloneDestYourFork") : t("projectDialog.cloneDestTheRepo")} {t("projectDialog.cloneDestMid")}{" "}
                {safeName || "<name>"} {t("projectDialog.cloneDestPost")}
              </span>
            )}
          </label>
        )}

        {/* A remote project has these at the top of this step. */}
        {!isRemoteProject && nameField}
        {!isRemoteProject && descriptionField}
        {!isRemoteProject && tagsField}

        {/* D14: the pill's auto-connect choice, asked at creation for a project
            that has nothing to open without its host. Pre-ticked only when it can
            be silent; the never-prompt path re-checks on every connect anyway. */}
        {remoteOnly && (
          <label
            className={`toggle-card${autoConnect ? " is-on" : ""}`}
            title={hostIsHpc ? t("autoConnect.hpcTitle") : undefined}
          >
            <span className="toggle-card-body">
              <span className="toggle-card-title">{t("pill.autoConnectOnLaunch")}</span>
              <span className="toggle-card-desc">{t("remoteConnect.autoConnectTitleEligible")}</span>
            </span>
            <span className="eld-switch">
              <input
                type="checkbox"
                checked={autoConnect}
                disabled={hostIsHpc}
                onChange={(e) => setAutoConnectChoice(e.target.checked)}
              />
              <span className="eld-switch-track" aria-hidden="true" />
            </span>
          </label>
        )}

        <h3 className="project-form-heading">{t("projectDialog.gitHostingLabel")}</h3>
        <label>
          {t("projectDialog.gitHostingLabel")}
          <Dropdown
            className="dropdown-block"
            value={gitType}
            onChange={(v) => {
              setGitTypeTouched(true);
              setGitType(v);
            }}
            options={[
              { value: "none", label: t("projectDialog.gitNoneOpt") },
              { value: "local", label: t("projectDialog.gitLocalOpt") },
              { value: "remote-private", label: t("projectDialog.gitRemotePrivateOpt") },
              { value: "remote-public", label: t("projectDialog.gitRemotePublicOpt") },
            ]}
          />
          <span className="ssh-optional-hint">
            {t("projectDialog.gitHostingHintPre")}
            {isRemoteProject
              ? ` ${t("projectDialog.gitHostingHintRemoteSuffix")}`
              : "."}
          </span>
          {/* Say where the filled-in answer came from — a field that changes
              under the user is only helpful if it names its source. */}
          {isCloneImport && originProvider && !gitTypeTouched && (
            <span className="ssh-optional-hint">
              {cloneVisibility === "public" || cloneVisibility === "private"
                ? t("projectDialog.gitHostingFromClone", {
                    provider: originProvider === "gitlab" ? "GitLab" : "GitHub",
                    visibility: t(
                      cloneVisibility === "public"
                        ? "projectDialog.visibilityPublic"
                        : "projectDialog.visibilityPrivate",
                    ),
                  })
                : t("projectDialog.gitHostingFromCloneProviderOnly", {
                    provider: originProvider === "gitlab" ? "GitLab" : "GitHub",
                  })}{" "}
              <UntestedTag id="projectDialog.2" />
            </span>
          )}
          {/* The origin URL itself is never shown: it may carry a token. */}
          {isHostedFolderImport && !gitTypeTouched && (
            <span className="ssh-optional-hint">
              {!originProvider
                ? t("projectDialog.gitHostingFromOriginOther")
                : cloneVisibility === "public" || cloneVisibility === "private"
                  ? t("projectDialog.gitHostingFromOrigin", {
                      provider: originProvider === "gitlab" ? "GitLab" : "GitHub",
                      visibility: t(
                        cloneVisibility === "public"
                          ? "projectDialog.visibilityPublic"
                          : "projectDialog.visibilityPrivate",
                      ),
                    })
                  : t("projectDialog.gitHostingFromOriginProviderOnly", {
                      provider: originProvider === "gitlab" ? "GitLab" : "GitHub",
                    })}{" "}
              <UntestedTag id="projectDialog.5" />
            </span>
          )}
        </label>

        {/* Which host the repository is created on, and the promise that it is
            created *now* — the dropdown above used to record the intent and
            leave the publishing to the pill menu. */}
        {publishesAtCreation && (
          <label>
            {t("projectDialog.publishProviderLabel")}
            <Dropdown
              className="dropdown-block"
              value={publishProvider}
              onChange={setPublishProvider}
              options={[
                {
                  value: "",
                  label: t("projectDialog.publishProviderFromConnection", {
                    provider: publishProviderResolved === "gitlab" ? "GitLab" : "GitHub",
                  }),
                },
                { value: "github", label: "GitHub" },
                { value: "gitlab", label: "GitLab" },
              ]}
            />
            <span className="ssh-optional-hint">
              {t("projectDialog.publishAtCreationHint", {
                provider: publishProviderResolved === "gitlab" ? "GitLab" : "GitHub",
              })}{" "}
              <UntestedTag id="projectDialog.3" />
            </span>
          </label>
        )}

        {/* The two shapes that keep the push target but cannot publish from
            here — say so, rather than leave a chosen "push to GitHub" looking
            like it already happened. */}
        {wantsRemoteGit && !isCloneImport && (isVmProject || isRemoteProject) && (
          <span className="ssh-optional-hint">
            {isVmProject
              ? t("projectDialog.publishLaterVmHint")
              : remoteOnly
                ? t("projectDialog.publishLaterRemoteOnlyHint")
                : t("projectDialog.publishLaterRemoteHint")}
          </span>
        )}

        {needsPublishCliInstall && (
          <div className="tex-install-banner" role="status">
            <span className="tex-install-banner-text">
              {t("projectDialog.publishCliMissingPre")} <code>{publishCli.bin}</code>{" "}
              {t("projectDialog.publishCliMissingMid")} <code>{publishCli.bin} auth login</code>
              {t("projectDialog.publishCliMissingPost")}
            </span>
            <code className="ollama-install-cmd">{publishCli.cmd}</code>
            <button
              type="button"
              className="ollama-action-btn primary"
              title={t("projectDialog.runInTerminalTitle")}
              onClick={() =>
                runInstallInTab(
                  t("projectDialog.installBinLabel", { bin: publishCli.bin }),
                  publishCli.cmd,
                  IS_HOST_WINDOWS ? "default" : "bash",
                )
              }
            >
              {t("projectDialog.runInTerminalBtn")}
            </button>
          </div>
        )}

        {needsGitConnection && (
          <div className="git-connect-notice" role="status">
            <span>
              {t("projectDialog.needsGitConnectionText")}
            </span>
            <button type="button" onClick={openGitHostingSettings}>
              {t("projectDialog.setUpGitHostingBtn")}
            </button>
          </div>
        )}

        {needsGitInstall && (
          <div className="tex-install-banner" role="status">
            <span className="tex-install-banner-text">
              {t("projectDialog.needsGitInstallTextPre")}{isCloneImport ? t("projectDialog.needsGitInstallOrClone") : ""}.
            </span>
            <code className="ollama-install-cmd">{GIT_INSTALL_CMD}</code>
            <button
              type="button"
              className="ollama-action-btn primary"
              title={t("projectDialog.runInTerminalTitle")}
              onClick={() =>
                runInstallInTab(t("projectDialog.installGitLabel"), GIT_INSTALL_CMD, IS_HOST_WINDOWS ? "default" : "bash")
              }
            >
              {t("projectDialog.runInTerminalBtn")}
            </button>
          </div>
        )}

        {(containerAvailable || vmSelectable || runInContainer || isVmProject || bootingVm) && <h3 className="project-form-heading">{t("projectDialog.groupExecution")}</h3>}
        {(containerAvailable || vmSelectable) && (
          <label title={t("projectDialog.trustTierTitle")}>
            {t("projectDialog.trustTierLabel")}
            <Dropdown
              className="dropdown-block"
              value={tier}
              onChange={(v) => setTierChoice(v as "local" | "container" | "vm")}
              options={[
                {
                  value: "local",
                  // Windows has no agent sandbox (`agent_fence`); elsewhere local agents run in it.
                  label: t(IS_HOST_WINDOWS ? "projectDialog.tierLocalOptNoSandbox" : "projectDialog.tierLocalOpt"),
                },
                ...(containerAvailable
                  ? [{ value: "container", label: t("projectDialog.tierContainerOpt") }]
                  : []),
                ...(vmOk ? [{ value: "vm", label: t("projectDialog.tierVmOpt") }] : []),
              ]}
            />
            <UntestedTag id="projectDialog.4" />
          </label>
        )}
        {runInContainer && (
          <div className="project-dialog-path">
            {kind === "import"
              ? t("projectDialog.runInContainerImportHint")
              : t("projectDialog.runInContainerHint")}
          </div>
        )}
        {isVmProject && (
          <div className="project-dialog-path">
            {t("projectDialog.tierVmHint")}
            {isCloneImport ? ` ${t("projectDialog.tierVmCloneHint")}` : ""}
          </div>
        )}
        {isVmProject && vmDoctor && !vmDoctor.base_image_ready && (
          <div className="project-dialog-path">
            {t("projectDialog.vmBaseMissing")}{" "}
            {vmDoctor.fetch_command && (
              <button
                type="button"
                onClick={() =>
                  runInstallInTab("VM base image", vmDoctor.fetch_command!, IS_HOST_WINDOWS ? "default" : "bash")
                }
              >
                {t("projectDialog.vmFetchBaseBtn")}
              </button>
            )}
          </div>
        )}
        {/* The tier is supported here but something is missing — name it, with
            the doctor's own actionable sentences, and (house rule: an install is
            one click, never a command to retype) offer to run the install for
            the pieces a package manager can actually supply. What it cannot —
            /dev/kvm access, disk space — stays a sentence, and the doctor omits
            the command entirely then. */}
        {vmSelectable && vmDoctor && vmDoctor.supported && !vmDoctor.ok && (
          <div className="project-dialog-path">
            {t("projectDialog.vmUnavailable")} {vmDoctor.reasons.join(" ")}
            {vmDoctor.install_command && (
              <>
                {" "}
                <button
                  type="button"
                  onClick={() => {
                    setVmInstalling(true);
                    runInstallInTab(
                      t("projectDialog.vmInstallLabel"),
                      vmDoctor.install_command!,
                      IS_HOST_WINDOWS ? "default" : "bash",
                    );
                  }}
                >
                  {t("projectDialog.vmInstallBtn")}
                </button>
              </>
            )}
          </div>
        )}
        {bootingVm && (
          <div className="project-dialog-path">{t("projectDialog.vmBooting")}</div>
        )}

        <h3 className="project-form-heading">{t("agentPrivacy.title")}</h3>
        <label className={`toggle-card${localOnly ? " is-on" : ""}`}>
          <span className="toggle-card-body">
            <span className="toggle-card-title">
              {t("agentPrivacy.localTitle")} <UntestedTag id="projectDialog.localModelsOnly" />
            </span>
            <span className="toggle-card-desc">
              {localOnlyOffered ? t("projectDialog.localOnlyDesc") : t("projectDialog.localOnlyUnavailable")}
              {localOnlyOffered && runInContainer && (
                <>
                  {" "}
                  {t("projectDialog.localOnlyContainerNote")} <UntestedTag id="projectDialog.localModelsOnlyContainer" />
                </>
              )}
            </span>
          </span>
          <span className="eld-switch">
            <input
              type="checkbox"
              checked={localOnly}
              disabled={!localOnlyOffered}
              onChange={(e) => toggleLocalModelsOnly(e.target.checked)}
            />
            <span className="eld-switch-track" aria-hidden="true" />
          </span>
        </label>

        <h3 className="project-form-heading">{t("projectDialog.groupSetup")}</h3>
        {kind === "import" && !isRemoteProject && importSource === "folder" && (
          <label>
            {t("projectDialog.importModeLabel")}
            <Dropdown
              className="dropdown-block"
              value={mode}
              onChange={setMode}
              options={[
                { value: "keep", label: t("projectDialog.modeKeepOpt") },
                { value: "copy", label: t("projectDialog.modeCopyOpt") },
                { value: "move", label: t("projectDialog.modeMoveOpt") },
              ]}
            />
          </label>
        )}
        {kind === "import" && !isRemoteProject && importSource === "folder" && mode === "move" && (
          <div className="project-dialog-error" role="alert" data-testid="import-move-danger">
            {t("projectDialog.modeMoveDanger")}
          </div>
        )}

        {kind === "import" && isRemoteProject && !hostClone && (
          <div className="project-dialog-path">
            {t("projectDialog.remoteImportKeepsFolder")}
          </div>
        )}

        <label className="skip-scaffold-row">
          <Toggle
            size="sm"
            checked={skipScaffold}
            onChange={(e) => setSkipScaffold(e.target.checked)}
          />
          {t("projectDialog.skipScaffoldLabel")}
        </label>

        {kind === "import" && !isRemoteProject && importSource === "folder" && mode !== "keep" && (
          <label className="manual-validation-row">
            <Toggle
              size="sm"
              aria-describedby={!manualValidationConfirmed ? "project-validation-error" : undefined}
              checked={manualValidationConfirmed}
              onChange={(e) => setManualValidationConfirmed(e.target.checked)}
            />
            {mode === "copy" ? t("projectDialog.manualValidationCopy") : t("projectDialog.manualValidationMove")}
            {!manualValidationConfirmed && <span id="project-validation-error" className="ssh-optional-hint">{t("projectDialog.validationRequired")}</span>}
          </label>
        )}
        {/* The scaffold preview reads the source folder off the disk, so it only
            applies to a folder import — a clone's tree doesn't exist yet. Missing
            scaffold files are still written after the clone (unless skipped);
            they just can't be previewed or agent-filled from here. */}
        {kind === "import" && !isRemoteProject && importSource === "folder" && !skipScaffold && (
          <div className="scaffold-popover" role="group" aria-label={t("projectDialog.scaffoldGuidanceAria")}>
            <div className="scaffold-popover-title">{t("projectDialog.importGuidanceTitle")}</div>
            <ol className="scaffold-steps">
              <li>{t("projectDialog.stepSelectSource")}</li>
              <li>
                {mode === "keep"
                  ? t("projectDialog.stepRegisterKeep")
                  : mode === "copy"
                    ? t("projectDialog.stepCopyValidate")
                    : t("projectDialog.stepMoveValidate")}
              </li>
              <li>{t("projectDialog.stepCreateScaffold")}</li>
              <li>{t("projectDialog.stepWriteProjectJson")}</li>
            </ol>


            <label className="scaffold-fill-all-row">
              <span>{t("projectDialog.fillAllLabel")}</span>
              <Dropdown
                value=""
                placeholder={missingFillableScaffoldCount === 0 ? t("projectDialog.noMissingFiles") : t("projectDialog.chooseFillMode")}
                disabled={missingFillableScaffoldCount === 0}
                onChange={(v) => {
                  if (v) applyScaffoldFillAll(v);
                }}
                options={fillOptions}
              />
            </label>

            <div className="scaffold-list">
              {scaffoldPreview.map((item) => (
                <div className="scaffold-row" key={item.path}>
                  <div className="scaffold-file">
                    <span>{item.path}</span>
                    <small>{scaffoldStatusText(item)}</small>
                  </div>
                  {item.kind === "file" ? (
                    <Dropdown
                      value={item.exists ? "none" : scaffoldFillModes[item.path] ?? "none"}
                      disabled={item.exists}
                      onChange={(v) =>
                        setScaffoldFillModes((current) => ({ ...current, [item.path]: v }))
                      }
                      options={fillOptions}
                    />
                  ) : (
                    <span className="scaffold-row-status">{t("projectDialog.statusOnly")}</span>
                  )}
                </div>
              ))}
              {!sourceDir && <div className="scaffold-empty">{t("projectDialog.chooseSourceToPreview")}</div>}
              {sourceDir && !scaffoldPreview.length && !scaffoldError && (
                <div className="scaffold-empty">{t("projectDialog.loadingScaffoldPreview")}</div>
              )}
              {scaffoldError && <ErrorNote className="project-dialog-error" error={scaffoldError} />}
            </div>
          </div>
        )}

        <div className="project-dialog-path">
          {isRemoteProject ? (
            remoteChosenPath ? (
              <span className="remote-chosen-summary">
                <span className="remote-chosen-text">
                  {remoteJoinsName
                    ? t("projectDialog.remoteDestinationLabel", { path: joinRemotePath(remoteParent, hostFolderName || "<name>") })
                    : t("projectDialog.remoteLocationLabel", { path: remoteChosenPath })}
                </span>
                {/* Wrong folder committed at the browse step? Jump straight back
                    to it (the browser keeps its place) to pick another — without
                    hunting for the footer's generic Back button. Windows manual
                    has no browse step, so Back lands on the connect path field. */}
                <button
                  type="button"
                  className="remote-change-folder-btn"
                  disabled={busy}
                  onClick={goBack}
                  title={
                    winManual
                      ? t("projectDialog.changeFolderTitleWinManual")
                      : t("projectDialog.changeFolderTitleBrowse")
                  }
                >
                  {t("projectDialog.changeFolderBtn")}
                </button>
              </span>
            ) : (
              ""
            )
          ) : kind === "new" || isCloneImport || mode !== "keep" ? (
            targetDir ? t("projectDialog.destinationLabel", { path: targetDir }) : ""
          ) : sourceDir ? (
            t("projectDialog.locationColonLabel", { path: sourceDir })
          ) : (
            ""
          )}
        </div>
        {folderExists && newFolderToCheck && !conflict && (
          <div className="project-dialog-error" role="alert">
            {t("projectDialog.folderExists", { path: newFolderToCheck })}
          </div>
        )}
        {/* Already a project. A dead-end error would leave the user to find it
            themselves, so the notice names it and offers to open it instead. */}
        {conflict && (
          <div className="project-dialog-error project-dialog-conflict">
            <span>{t(CONFLICT_KEY[conflict.kind], { name: conflict.name })}</span>
            <button
              type="button"
              className="remote-change-folder-btn"
              onClick={() => void openExisting(conflict)}
            >
              {t("projectDialog.conflictOpen")}
            </button>
          </div>
        )}
        </>
        )}

        </div>
        <div className="dialog-fixed-footer">
          {error && <ErrorNote className="project-dialog-error" role="alert" error={error} />}
          {busy && progress && (
            <ol role="status" className="project-dialog-progress">
              {progress.steps.map((s, i) => {
                const state = i < progress.current ? "done" : i === progress.current ? "active" : "pending";
                const detail = state === "active" ? stepDetail(s) : "";
                return (
                  <li key={s} data-state={state}>
                    <span className="project-dialog-progress-mark" aria-hidden="true">
                      {state === "done" ? "✓" : state === "active" ? "›" : "·"}
                    </span>
                    <span className="project-dialog-progress-body">
                      <span className="project-dialog-progress-label">
                        {stepLabel(s)}
                        {state === "active" && (
                          <span className="project-dialog-progress-elapsed">
                            {formatElapsed(progressNow - progress.since)}
                          </span>
                        )}
                      </span>
                      {detail && <span className="project-dialog-progress-detail">{detail}</span>}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          {busy && !progress && <div role="status" className="project-dialog-path">{cloning ? t("projectDialog.cloningEllipsis") : publishing ? t("projectDialog.publishingEllipsis") : bootingVm ? t("projectDialog.vmBooting") : initializing ? t("projectDialog.initHostWorking") : t("projectDialog.working")}</div>}
        <div className="project-dialog-actions">
          <button type="button" onClick={onClose}>{t("common.cancel")}</button>
          {isRemoteProject && stepIdx > 0 && (
            <button type="button" disabled={busy} onClick={goBack}>
              {t("common.back")}
            </button>
          )}
          {isRemoteProject && step !== "details" ? (
            <button type="button" disabled={!canNext || busy} onClick={goNext}>
              {t("common.next")}
            </button>
          ) : (
            <button type="button" disabled={!canSubmit || busy} onClick={() => void submit()}>
              {cloning
                ? isForkImport
                  ? t("projectDialog.forking")
                  : t("projectDialog.cloningEllipsis")
                : publishing
                  ? t("projectDialog.publishingEllipsis")
                  : busy
                    ? t("projectDialog.working")
                    : pendingPublish
                      ? t("projectDialog.retryPublish")
                      : pendingInit
                        ? t("projectDialog.initHostRetry")
                      : kind === "new"
                        ? t("projectDialog.create")
                        : isForkImport
                          ? t("projectDialog.forkAndImport")
                          : isCloneImport
                            ? t("projectDialog.cloneAndImport")
                            : t("projectDialog.import")}
            </button>
          )}
        </div>
        </div>
      </div>
      {dialogs}
    </div>
  );
}
