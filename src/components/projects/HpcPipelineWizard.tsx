import { useModalFocus } from "../../hooks/useModalFocus";
/**
 * The guided **HPC pipeline wizard** (`docs/quirky-knitting-umbrella` plan
 * Phases B + C).
 *
 * A newcomer to a SLURM cluster has to log in, get a piece of the parallel
 * filesystem to work in, create a project there, get their data across, write a
 * batch script, submit it, and tail the log — a lot of steps, each easy to get
 * subtly wrong. This stepper walks the whole path **by composing the existing
 * flows** rather than reimplementing them:
 *
 *  1. **Login** — `RemoteProjectSection` + `useRemoteSession` (SSH connect + optional
 *     OpenVPN + the live remote folder browser).
 *  2. **Project** — a name + local-mirror location.
 *  3. **Workspace** (Phase C, skipped on a host without the tooling) — allocate or
 *     pick an `hpc-workspace` (`lib/remote/hpc/hpcWorkspace`), **then** create the project.
 *     This step exists because `$HOME` on a cluster is a small, quota'd, code-only
 *     filesystem: bulk data belongs in a time-limited workspace on the parallel
 *     filesystem. It has to come *before* the project is created and before a
 *     single byte is uploaded, because the whole integration is that the chosen
 *     workspace becomes the project's **remote root** — every existing transport
 *     (SFTP upload, byte-sync, git lockstep, run tabs) then lands there instead of
 *     `$HOME` with no change of its own.
 *  4. **Load data** (skippable) — pick local files → stream them to the host over
 *     the pooled SFTP (`remote_upload_file`) — i.e. into the workspace.
 *  5. **Run job** — edit a starter `.slurm`'s `#SBATCH` directives (the Phase-A
 *     splice helpers), write it to the host, and **Submit** it (Phase-A
 *     `submitSlurmJob`, which opens a log tab).
 *  6. **Watch** — the log tab is already tailing; point at the Jobs view (⚙) and
 *     finish.
 *
 * Everything new is `untested` until QA'd on a real cluster.
 */

import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { RemoteProjectSection } from "./RemoteProjectSection";
import { useRemoteSession } from "./useRemoteSession";
import { useHpcPipelineStore } from "../../stores/remote/hpc/hpcPipeline";
import { useProjectsStore } from "../../stores/projects";
import { useGlobalMachinesStore } from "../../stores/remote/globalMachines";
import { resolveLocalMirror, resolveProjectDirectory, type ProjectEntry } from "../../types";
import { basename, resolvePath } from "../../lib/paths";
import { connectCreatedRemoteProject } from "../../lib/remote/remoteConnect";
import { writeFileBytes, writeFileText } from "../../lib/files/fileAccess";
import { isHpcHost, type Target } from "../../lib/remote/hpc/hpcHost";
import { useSettingsStore } from "../../stores/settings";
import { HpcHostToggle } from "./HpcHostToggle";
import { UntestedTag } from "../common/UntestedTag";
import {
  parseSbatchDirectives,
  directiveValue,
  spliceDirective,
  submitSlurmJob,
  COMMON_SBATCH_KEYS,
} from "../../lib/remote/hpc/slurm";
import { logOutputPattern, type HpcWorkspace, type HpcAnchor } from "../../lib/remote/hpc/hpcWorkspace";
import { HpcScratchFields, HpcWorkspaceExtras, HpcWorkspaceFields } from "./HpcWorkspaceFields";
import { useHpcWorkspace, type HpcWorkspaceState, type WsLayout } from "./useHpcWorkspace";
import { useT, type TranslationKey } from "../../lib/i18n";
import { CheckIcon, CloseIcon, GearIcon, UploadIcon } from "../common/icons/Icon";
import { ErrorNote } from "../common/ErrorNote";

type Step = "login" | "project" | "workspace" | "data" | "run" | "watch";

/** Human labels for the `#SBATCH` keys the run step surfaces, keyed to translation keys. */
const SBATCH_LABEL_KEYS: Record<string, TranslationKey> = {
  "job-name": "hpcWizard.sbatchJobName",
  partition: "hpcWizard.sbatchPartition",
  time: "hpcWizard.sbatchTime",
  nodes: "hpcWizard.sbatchNodes",
  ntasks: "hpcWizard.sbatchTasks",
  "cpus-per-task": "hpcWizard.sbatchCpusPerTask",
  mem: "hpcWizard.sbatchMemory",
  gres: "hpcWizard.sbatchGres",
  output: "hpcWizard.sbatchOutput",
};

/** A sensible starter batch script. Edit the `#SBATCH` directives to match your
 *  cluster's partitions/limits and your job's needs. */
const STARTER_SLURM = `#!/bin/bash
#SBATCH --job-name=myjob
#SBATCH --account=<account>
#SBATCH --partition=<partition>
#SBATCH --time=01:00:00
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --mem=8G
#SBATCH --output=slurm-%j.out

# Runs on a compute node via SLURM — never the login node.
# Set --account to your working group's allocation: many clusters reject a job
# with no account. Match --partition and the module name below to
# your cluster; check its usage policy (e.g. any acknowledgement it asks for).

module load Python
python --version
echo "Replace this with your job."
`;

const STARTER_NAME = "job.slurm";

/** Mounted once in AppShell; renders the wizard when the store says it's open. */
export function HpcPipelineWizardHost() {
  const open = useHpcPipelineStore((s) => s.open);
  const close = useHpcPipelineStore((s) => s.close);
  if (!open) return null;
  return <HpcPipelineWizard onClose={close} />;
}

function HpcPipelineWizard({ onClose }: { onClose: () => void }) {
  const t = useT();
  const modalRef = useModalFocus(onClose);
  const addProject = useProjectsStore((s) => s.addProject);
  const registerGlobalMachine = useGlobalMachinesStore((s) => s.register);
  const remote = useRemoteSession({ kind: "new" });
  const {
    isRemoteProject,
    isRemote,
    remoteConn,
    toggleRemoteProject,
    remoteBrowsePath,
    remoteChosenPath,
    setRemoteChosenPath,
    rememberChosenPath,
    remotePassword,
    buildRemoteSpec,
  } = remote;

  // Once the cluster login goes live, surface that host in the header's global
  // machines list too — it's now a project-free, already-authenticated
  // connection the user can reuse across projects (or drag onto one as a
  // compute host). Registration is idempotent by target and best-effort, so it
  // never blocks the wizard.
  useEffect(() => {
    if (!isRemote || !remoteConn) return;
    void registerGlobalMachine({
      user: remoteConn.user ?? undefined,
      host: remoteConn.host,
      port: remoteConn.port ?? undefined,
    });
  }, [isRemote, remoteConn, registerGlobalMachine]);

  const [step, setStep] = useState<Step>("login");
  const [projectsRoot, setProjectsRoot] = useState("");
  const [mirrorParent, setMirrorParent] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<ProjectEntry | null>(null);

  // ── Workspace step (Phase C) ───────────────────────────────────────────────
  // The folder the login step browsed to — kept so the "keep the project in
  // $HOME and link the workspace in" layout can put it back as the remote root
  // after the workspace layout has pointed it elsewhere.
  const [browsedPath, setBrowsedPath] = useState("");
  const [linkedAt, setLinkedAt] = useState("");
  const [anchor, setAnchor] = useState<HpcAnchor | null>(null);

  // Force remote on for the whole wizard — an HPC project is remote by definition.
  useEffect(() => {
    if (!isRemoteProject) toggleRemoteProject(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Seed the local roots from the backend defaults (mirror of ProjectDialog).
  useEffect(() => {
    invoke<string>("projects_root_dir").then(setProjectsRoot).catch(() => {});
    invoke<string>("remote_mirror_root_dir")
      .then((dir) => setMirrorParent((cur) => cur || dir.replace(/\/+$/, "")))
      .catch(() => {});
  }, []);

  const safeName = useMemo(
    () => name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, ""),
    [name],
  );

  // The host is asked as soon as the login is live: the Workspace step needs to
  // know whether it has anything to offer *before* the user gets there.
  const ws = useHpcWorkspace({
    enabled: isRemote,
    conn: remoteConn,
    password: remotePassword,
    safeName,
    scratch: true,
    anchorWithoutWorkspace: true,
  });
  const { workspace, layout, linkName } = ws;

  // Commit the browsed remote folder and advance — mirrors ProjectDialog's
  // `useThisRemoteFolder`.
  const useThisFolder = () => {
    const chosen = remoteBrowsePath || "/";
    setRemoteChosenPath(chosen);
    setBrowsedPath(chosen);
    rememberChosenPath(chosen);
    setStep("project");
  };

  // The workspace layout decides the project's REMOTE ROOT — that single
  // assignment is the whole integration, because `buildRemoteSpec` derives the
  // host path from `remoteChosenPath` and every transport follows it from there.
  useEffect(() => {
    if (created) return; // the spec is already fixed once the project exists
    const root = ws.root ?? browsedPath;
    if (root) setRemoteChosenPath(root);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.root, browsedPath, created]);

  const chooseMirror = async () => {
    const picked = await open({ directory: true, multiple: false, defaultPath: mirrorParent || undefined });
    if (typeof picked === "string") setMirrorParent(picked.replace(/\/+$/, ""));
  };

  const canCreate = Boolean(name.trim() && safeName && remoteChosenPath && mirrorParent.trim());

  const createProject = async () => {
    setError("");
    setBusy(true);
    try {
      const remoteSpec = buildRemoteSpec(safeName);
      const targetDir = projectsRoot ? `${projectsRoot}/${safeName}` : "";
      const project = await invoke<ProjectEntry>("create_project", {
        req: {
          name,
          directory: targetDir,
          description: "",
          gitType: "local",
          skipScaffold: false,
          remote: remoteSpec,
          mirrorParent,
        },
      });
      rememberChosenPath();
      await addProject(project); // adds + activates
      setCreated(project);
      // Its first pooled connect, with the password typed here or, with none,
      // `viaLogin` (it rides the login terminal's master) — see the helper.
      void connectCreatedRemoteProject(project.id, remotePassword);
      // The link, the folders, the home anchor and the project's own record of its
      // workspace: none of it can undo a created project, so a failure only reports.
      const set = await ws.finish(project);
      setLinkedAt(set.linkedAt);
      setAnchor(set.anchor);
      const hpc = set.hpc;
      if (hpc) {
        // Mirror it into the live entry too: the store was populated by
        // `addProject` before this record existed, and without this the expiry
        // banner and the log-dir fallback would only start working after a
        // relaunch re-read projects.json.
        useProjectsStore.setState((s) => ({
          projects: s.projects.map((p) => (p.id === project.id ? { ...p, hpc } : p)),
        }));
      }
      if (set.errors.length > 0) setError(set.errors.join("\n"));
      setStep("data");
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div ref={modalRef} tabIndex={-1} role="dialog" aria-modal="true" className="project-dialog dialog-framed hpc-wizard" onMouseDown={(e) => e.stopPropagation()}>
        <div className="settings-title-row">
          <h2>
            {t("hpcWizard.title")} <UntestedTag id="hpcWizard.title" />
          </h2>
          <button aria-label={t("common.close")} type="button" className="dialog-close-btn" onClick={onClose}><CloseIcon /></button>
        </div>
        <div className="dialog-scroll">
        <StepTrail step={step} />
        {error && <ErrorNote className="project-dialog-error" error={error} />}

        {step === "login" && (
          <>
            <p className="ssh-optional-hint">
              {t("hpcWizard.loginHint")}
            </p>
            <RemoteProjectSection
              kind="new"
              hostFolder={safeName}
              onClose={onClose}
              onUseThisFolder={useThisFolder}
              remote={remote}
            />
          </>
        )}

        {step === "project" && (
          <>
            {ws.info?.slurm && remoteConn && (
              <HpcTagSuggestion
                target={{ user: remoteConn.user ?? undefined, host: remoteConn.host, port: remoteConn.port ?? undefined }}
              />
            )}
            <label>
              {t("hpcWizard.projectNameLabel")}
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="my-experiment"
              />
            </label>
            <label>
              {t("hpcWizard.mirrorLabel")}
              <div className="folder-picker-row">
                <span title={mirrorParent}>{mirrorParent || t("hpcWizard.noFolderSelected")}</span>
                <button type="button" onClick={chooseMirror}>{t("hpcWizard.browseBtn")}</button>
              </div>
              <span className="ssh-optional-hint">
                {t("hpcWizard.hostPathHintPre")} {browsedPath}/{safeName || "<name>"} {t("hpcWizard.hostPathHintPost")}
              </span>
            </label>
            <div className="project-dialog-actions">
              <button type="button" onClick={() => setStep("login")}>{t("common.back")}</button>
              <button
                type="button"
                disabled={!name.trim() || !safeName || !mirrorParent.trim()}
                onClick={() => setStep("workspace")}
              >
                {t("common.next")}
              </button>
            </div>
          </>
        )}

        {step === "workspace" && (
          <WorkspaceStep
            ws={ws}
            safeName={safeName}
            browsedPath={browsedPath}
            busy={busy}
            canCreate={canCreate}
            onBack={() => setStep("project")}
            onCreate={() => void createProject()}
          />
        )}

        {step === "data" && created && (
          <DataStep
            project={created}
            workspace={workspace}
            layout={layout}
            linkName={linkName}
            linkedAt={linkedAt}
            onBack={() => setStep("workspace")}
            onNext={() => setStep("run")}
          />
        )}

        {step === "run" && created && (
          <RunStep
            project={created}
            logsDir={anchor?.logs_dir ?? ""}
            dataHint={
              workspace
                ? layout === "in-workspace"
                  ? `# This project lives in workspace '${workspace.id}' (${workspace.path}) —\n# its data is on the cluster's parallel filesystem, not in your home quota.`
                  : `# Bulk data: ./${linkName} → workspace '${workspace.id}' (${workspace.path}).`
                : ""
            }
            onBack={() => setStep("data")}
            onSubmitted={() => setStep("watch")}
            onMirrorError={setError}
          />
        )}

        {step === "watch" && (
          <>
            <p>
              {t("hpcWizard.watchPre")} <GearIcon /> {t("hpcWizard.watchMid")}{" "}
              <em>{t("hpcWizard.watchWatchWord")}</em> {t("hpcWizard.watchAnd")}{" "}
              <em>{t("hpcWizard.watchCancelWord")}</em>.
            </p>
            <div className="project-dialog-actions">
              <button type="button" onClick={onClose}>{t("hpcWizard.done")}</button>
            </div>
          </>
        )}
        </div>
      </div>
    </div>
  );
}

/** SLURM was found: offer the HPC tag. The switch is the tag's own; the user's click
 *  sets it, finding a scheduler never does (it says nothing about who minds). */
function HpcTagSuggestion({ target }: { target: Target }) {
  const t = useT();
  const tagged = useSettingsStore((s) => isHpcHost(s.settings, target));
  return (
    <div>
      {!tagged && (
        <span className="ssh-optional-hint">
          {t("hpcHost.suggest")} <UntestedTag id="hpcHost.suggest" />
        </span>
      )}
      <HpcHostToggle target={target} />
    </div>
  );
}

/** The step breadcrumb across the top of the wizard. */
function StepTrail({ step }: { step: Step }) {
  const t = useT();
  const steps: { id: Step; label: string }[] = [
    { id: "login", label: t("hpcWizard.stepLogin") },
    { id: "project", label: t("hpcWizard.stepProject") },
    { id: "workspace", label: t("hpcWizard.stepWorkspace") },
    { id: "data", label: t("hpcWizard.stepData") },
    { id: "run", label: t("hpcWizard.stepRun") },
    { id: "watch", label: t("hpcWizard.stepWatch") },
  ];
  const idx = steps.findIndex((s) => s.id === step);
  return (
    <div className="hpc-wizard-trail">
      {steps.map((s, i) => (
        <span
          key={s.id}
          className={`hpc-wizard-trail-step${i === idx ? " active" : ""}${i < idx ? " done" : ""}`}
        >
          {i + 1}. {s.label}
        </span>
      ))}
    </div>
  );
}

/**
 * Step 3 (Phase C): get a **workspace** before anything is created or uploaded
 * (`HpcWorkspaceFields`). The project is created *here*, at the end, because its
 * remote root is what this step decides. A host without the tooling offers the big
 * filesystems it nominates instead, above the same extras and the same Create
 * button, so there is exactly one creation path.
 */
function WorkspaceStep({
  ws,
  safeName,
  browsedPath,
  busy,
  canCreate,
  onBack,
  onCreate,
}: {
  ws: HpcWorkspaceState;
  safeName: string;
  browsedPath: string;
  busy: boolean;
  canCreate: boolean;
  onBack: () => void;
  onCreate: () => void;
}) {
  const t = useT();
  const projectPath = `${(ws.root ?? browsedPath).replace(/\/+$/, "")}/${safeName || "<name>"}`;

  return (
    <>
      {!ws.info && <p className="ssh-optional-hint">{t("hpcWizard.checkingTooling")}</p>}
      {ws.info && !ws.available && (
        <HpcScratchFields ws={ws} browsedPath={browsedPath} projectPath={projectPath} />
      )}
      <HpcWorkspaceFields ws={ws} browsedPath={browsedPath} disabled={busy} />
      <HpcWorkspaceExtras ws={ws} disabled={busy} />

      <span className="ssh-optional-hint">
        {t("hpcWizard.projectOnHostLabel")} <code>{projectPath}</code>
      </span>
      <div className="project-dialog-actions">
        <button type="button" onClick={onBack}>{t("common.back")}</button>
        <button type="button" disabled={!canCreate || busy || ws.allocating} onClick={onCreate}>
          {busy
            ? t("hpcWizard.creating")
            : ws.workspace || !ws.available
              ? t("hpcWizard.createProject")
              : t("hpcWizard.createWithoutWorkspace")}
        </button>
      </div>
    </>
  );
}

/** Step 4: upload local files to the host over the pooled SFTP. Skippable.
 *  Uploads land in the project's remote root — which, after the Workspace step,
 *  is the workspace itself — or through the workspace symlink in the linked
 *  layout, so a "Load data" click never fills the user's home quota. */
function DataStep({
  project,
  workspace,
  layout,
  linkName,
  linkedAt,
  onBack,
  onNext,
}: {
  project: ProjectEntry;
  workspace: HpcWorkspace | null;
  layout: WsLayout;
  linkName: string;
  linkedAt: string;
  onBack: () => void;
  onNext: () => void;
}) {
  const t = useT();
  const [uploaded, setUploaded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Where an uploaded file lands. In the linked layout the workspace is reachable
  // only *through* the symlink, so the destination is prefixed with it — SFTP
  // follows the link on the host, which is the whole point of having made it.
  const destPrefix = workspace && layout === "link" && linkedAt ? `${linkName}/` : "";
  const destLabel = workspace
    ? layout === "in-workspace"
      ? workspace.path
      : linkedAt || `${linkName}${t("hpcWizard.linkNotCreatedSuffix")}`
    : (project.remote?.remote_path ?? t("hpcWizard.theProjectFolder"));

  const addFiles = async () => {
    setError("");
    const picked = await open({ multiple: true, directory: false });
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (paths.length === 0) return;
    setBusy(true);
    try {
      for (const p of paths) {
        const name = basename(p);
        await invoke("remote_upload_file", {
          projectId: project.id,
          localPath: p,
          destRel: `${destPrefix}${name}`,
        });
        setUploaded((u) => [...u, `${destPrefix}${name}`]);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className="ssh-optional-hint">
        {t("hpcWizard.dataHintPre")} <code>{destLabel}</code>
        {workspace ? ` ${t("hpcWizard.dataHintWorkspaceSuffix")}` : t("hpcWizard.dataHintPlainSuffix")}{" "}
        {t("hpcWizard.dataHintPost")}
      </p>
      {error && <ErrorNote className="project-dialog-error" error={error} />}
      <div className="folder-picker-row">
        <button type="button" disabled={busy} onClick={() => void addFiles()}>
          {busy ? t("hpcWizard.uploading") : t("hpcWizard.addFiles")}
        </button>
      </div>
      {uploaded.length > 0 && (
        <ul className="hpc-wizard-uploaded">
          {uploaded.map((f) => (
            <li key={f}><CheckIcon /> {f}</li>
          ))}
        </ul>
      )}
      <div className="project-dialog-actions">
        <button type="button" onClick={onBack}>{t("common.back")}</button>
        <button type="button" onClick={onNext}>
          {uploaded.length ? t("common.next") : t("hpcWizard.skip")}
        </button>
      </div>
    </>
  );
}

/** Step 5: edit a starter `.slurm`'s directives, write it to the host, submit.
 *  `dataHint` is a comment naming the workspace the data lives in — the job
 *  script is where the user will look for it next. */
function RunStep({
  project,
  logsDir,
  dataHint,
  onBack,
  onSubmitted,
  onMirrorError,
}: {
  project: ProjectEntry;
  logsDir: string;
  dataHint: string;
  /** The job ran, but its script did not reach the local copy. */
  onMirrorError: (message: string) => void;
  onBack: () => void;
  onSubmitted: () => void;
}) {
  const t = useT();
  // Two edits to the starter, both made once at mount: the workspace comment, and
  // — when a home anchor exists — `--output` routed into it, so the log outlives
  // the workspace the job ran in. The `--output` edit goes through
  // `spliceDirective` for the same reason every other directive edit does: it
  // rewrites that one line and leaves the rest of the script byte-identical.
  const [script, setScript] = useState(() => {
    let s = dataHint
      ? STARTER_SLURM.replace("\n# Runs on a compute node", `\n${dataHint}\n# Runs on a compute node`)
      : STARTER_SLURM;
    if (logsDir) s = spliceDirective(s, "output", logOutputPattern(logsDir));
    return s;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fields = useMemo(() => parseSbatchDirectives(script), [script]);
  const [edits, setEdits] = useState<Record<string, string>>({});

  const remoteRoot = project.remote?.remote_path ?? "";
  const scriptPath = `${remoteRoot.replace(/\/+$/, "")}/${STARTER_NAME}`;
  const projectDir = resolveProjectDirectory(project);

  const valueFor = (key: string) => edits[key] ?? directiveValue(fields, key);
  const commit = (key: string) => {
    const v = edits[key];
    if (v === undefined) return;
    setScript((s) => spliceDirective(s, key, v));
  };

  const submit = async () => {
    setError("");
    setBusy(true);
    try {
      // Write the (possibly edited) script to the host, then submit it.
      await writeFileText(scriptPath, script, project.id);
      // The same bytes in the local copy, for the user to commit: an identical
      // untracked twin on the host never blocks the sync of that commit.
      const mirror = resolveLocalMirror(project);
      if (mirror) {
        await writeFileBytes(resolvePath(mirror, STARTER_NAME), new TextEncoder().encode(script), project.id).catch(
          (err) => {
            console.warn("job script not written to the local copy", err);
            onMirrorError(t("hpcWizard.mirrorScriptFailed", { error: String(err) }));
          },
        );
      }
      await submitSlurmJob({
        file: scriptPath,
        projectDir,
        cwd: projectDir,
        projectId: project.id,
        scope: project.id,
        isRemote: true,
      });
      onSubmitted();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className="ssh-optional-hint">
        {t("hpcWizard.scriptHintPre")}<code>{STARTER_NAME}</code>{t("hpcWizard.scriptHintPost")}
      </p>
      {error && <ErrorNote className="project-dialog-error" error={error} />}
      <div className="slurm-directive-grid">
        {COMMON_SBATCH_KEYS.map((key) => (
          <label key={key} className="slurm-directive-field">
            <span className="slurm-directive-key">{SBATCH_LABEL_KEYS[key] ? t(SBATCH_LABEL_KEYS[key]) : key}</span>
            <input
              className="file-viewer-run-args-input"
              value={valueFor(key)}
              spellCheck={false}
              onChange={(e) => setEdits((m) => ({ ...m, [key]: e.target.value }))}
              onBlur={() => commit(key)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commit(key);
                }
              }}
            />
          </label>
        ))}
      </div>
      <div className="project-dialog-actions">
        <button type="button" onClick={onBack}>{t("common.back")}</button>
        <button type="button" disabled={busy} onClick={() => void submit()}>
          {busy ? t("hpcWizard.submitting") : <><UploadIcon /> {t("hpcWizard.submitJob")}</>}
        </button>
      </div>
    </>
  );
}
