import type { ProjectBox, ProjectEntry } from "./projects";

/* ── Project export / import (docs/context/project_transfer.md) ───────────── */

/** What a `.tabtivityproj` bundle actually carries (Rust `BundleContents`). */
export interface BundleContents {
  dir: boolean;
  state: boolean;
  mirror: boolean;
  gitHistory: boolean;
  /** `node_modules`, `.venv`, `target`, … were left out of the bundle. */
  rebuildableSkipped: boolean;
  /** The project's agent conversations travel (bundle format 2). */
  agentHistory?: boolean;
  /** `mirror` was packed from the host's own tree, not this machine's mirror. */
  mirrorFromHost?: boolean;
  files: number;
  bytes: number;
  /** Files the export could not carry (unreadable, a FIFO, too deep). */
  skipped?: number;
}

/** A remote project's two copies: which one an export packs. */
export type MirrorSource = "local" | "host";

/** `preview_host_export` — the host's tree measured for the export dialog.
 *  `files`/`bytes` leave out `.git` and the always-rebuildable folders. */
export interface HostTally {
  files: number;
  bytes: number;
  gitFiles: number;
  gitBytes: number;
  rebuildableFiles: number;
  rebuildableBytes: number;
}

/** One rebuildable folder the export preview found, biggest first. */
export interface RebuildableDir {
  /** Root-relative, `/`-separated — what `keepRebuildable` takes back. */
  path: string;
  files: number;
  bytes: number;
}

/** Why an export left an entry out. */
export type ExportSkipReason = "unreadable" | "special" | "tooDeep" | "link";

/** One entry an export left out. */
export interface SkippedEntry {
  path: string;
  reason: ExportSkipReason;
}

/** `preview_project_export` — what an export would carry, with sizes, so the
 *  dialog's toggles have numbers attached. */
export interface ExportPreview {
  projectId: string;
  name: string;
  remote: boolean;
  directory: string | null;
  directoryMissing: boolean;
  mirror: string | null;
  mirrorMissing: boolean;
  /** The project keeps no local copy (remote-only): `mirror` is null and the
   *  counts are 0 — its files can only be packed from the host. */
  remoteOnly?: boolean;
  files: number;
  bytes: number;
  gitFiles: number;
  gitBytes: number;
  rebuildableFiles: number;
  rebuildableBytes: number;
  rebuildableDirs: RebuildableDir[];
  /** Entries no toggle can carry (unreadable, FIFOs, too deep). */
  skipped: number;
  agentHistoryFiles: number;
  agentHistoryBytes: number;
  tabs: number;
  boxNames: string[];
  suggestedFileName: string;
  /** Machine token (`"vm"`) when this project cannot be exported. */
  blocked?: string;
}

/** `export_project`'s answer. `notes` are machine tokens worded by
 *  `transfer.note.*`. */
export interface ExportReport {
  path: string;
  bytes: number;
  files: number;
  payloadBytes: number;
  remote: boolean;
  notes: string[];
  /** What was left out, named (capped); `skippedCount` counts them all. */
  skipped: SkippedEntry[];
  skippedCount: number;
  agentFiles: number;
}

/** `project-export` progress event payload. */
export interface ExportProgress {
  projectId: string;
  phase: "start" | "file" | "done";
  done: number;
  total: number;
}

/** `inspect_project_export` — a bundle's manifest, read without unpacking. */
export interface BundleInfo {
  path: string;
  /** The member inside a project set this describes (pass it back as the
   *  import request's `member`); absent for a bundle file of its own. */
  member?: string;
  format: number;
  appVersion: string;
  exportedAt: string;
  projectId: string;
  name: string;
  remote: boolean;
  description: string | null;
  gitType: string | null;
  directory: string | null;
  mirror: string | null;
  contents: BundleContents;
  tabs: number;
  boxNames: string[];
  timeDays: number;
  /** A project with the bundle's own id is already registered here, so the
   *  import gets a fresh one (the original stays put). */
  idInUse: boolean;
  /** Name of the project a remote bundle's host+path already belongs to. */
  siteConflict?: string;
  suggestedParent: string;
  /** The project comes back without a local copy (a remote-only bundle that
   *  carries no tree): no mirror folder is made, so none is asked for. */
  remoteOnly?: boolean;
}

/** `remote_project_init_host`'s answer: what the host setup of a remote-only
 *  project wrote. `gitType` is the project's git type afterwards — `"none"` when
 *  the host could not `git init`. */
export interface HostInitReport {
  written: string[];
  kept: string[];
  git: "initialized" | "failed" | "skipped";
  committed: boolean;
  gitType: string;
}

/** `remote_unpair_mirror_preview`'s answer: what "Stop keeping a local copy"
 *  would leave behind (`docs/done/remote_only_projects_plan.md` E8). Every count
 *  blocks the conversion; `stoppedWorkers` is only named. */
export interface UnpairPreview {
  lockstepEnabled: boolean;
  mirrorIsRepo: boolean;
  commitsNotOnHost: number;
  uncommitted: number;
  /** Git-ignored files/folders in the mirror (never on the host through
   *  lockstep); `null` when git could not say. Absent from older backends. */
  ignored?: number | null;
  unpushedSyncEdits: number;
  localTabs: number;
  stoppedWorkers: string[];
  mirrorPath: string;
  mirrorExists: boolean;
  /** Where the folder ends up (empty when there is none). */
  keptAt: string;
  /** The folder is moved out of the state dir to `keptAt`. */
  moves: boolean;
  fingerprint: string;
}

/** `remote_unpair_mirror`'s answer. */
export interface UnpairOutcome {
  entry: ProjectEntry;
  keptAt: string;
  moved: boolean;
  /** The move out failed; the folder is still at `keptAt`. */
  moveError?: string | null;
  /** Copied to another drive: the copy is at `keptAt`, the original stays here. */
  originalKeptAt?: string | null;
}

/** One project's outcome in `export_project_set`. */
export interface ExportSetMember {
  projectId: string;
  name: string;
  /** Its export report; `path` is the entry name inside the set. */
  report?: ExportReport;
  /** Why it is not in the set (the others still are). */
  error?: string;
}

/** `export_project_set`'s answer. */
export interface ExportSetReport {
  path: string;
  bytes: number;
  members: ExportSetMember[];
  /** The box section's outcome; absent when no box was asked for. */
  box?: ExportBoxOutcome;
}

/** How the box section of a set export went. A failure here leaves the
 * members in the set. */
export interface ExportBoxOutcome {
  name: string;
  /** Files carried: folder files and conversation files. */
  files: number;
  skippedCount: number;
  /** What was left out, named. */
  skipped: SkippedEntry[];
  /** Why the box is not in the set. */
  error: string | null;
}

/** `preview_box_export` — what a box export would carry, with every switch on. */
export interface BoxExportPreview {
  boxId: string;
  name: string;
  /** The box's members (registered projects), in box order. */
  memberIds: string[];
  hasFolder: boolean;
  folderFiles: number;
  folderBytes: number;
  tabs: number;
  agentHistoryFiles: number;
  agentHistoryBytes: number;
}

/** What a box section carries, recorded at export. */
export interface BoxContents {
  folder: boolean;
  session: boolean;
  agentHistory: boolean;
  files: number;
  bytes: number;
  skipped: number;
}

/** `project-export-set` progress event payload. */
export interface ExportSetProgress {
  index: number;
  count: number;
  projectId: string;
  phase: "file" | "done";
  done: number;
  total: number;
}

/** One member of a project set as `inspect_project_bundle` read it. */
export interface SetMemberInfo {
  member: string;
  info?: BundleInfo;
  error?: string;
}

/** A project set, read without unpacking. */
export interface SetInfo {
  path: string;
  appVersion: string;
  exportedAt: string;
  members: SetMemberInfo[];
  suggestedParent: string;
  suggestedMirrorParent: string;
  /** The box the set was exported from. */
  box?: SetBoxInfo;
}

/** The box section of a set, as the import dialog shows it. */
export interface SetBoxInfo {
  name: string;
  /** `#rrggbb`. */
  color: string | null;
  /** Member entry names (`projects/…`) in box order. */
  members: string[];
  contents: BoxContents;
  /** Saved tabs in the box's session. */
  tabs: number;
  /** A box here with that name: the projects join it and none of the box's
   * own state is applied. */
  existingBoxId: string | null;
  /** The box section could not be read; the members still import. */
  error: string | null;
}

/** `import_box_from_set`'s request: run after the set's projects landed. */
export interface ImportBoxRequest {
  bundlePath: string;
  members: ImportedBoxMember[];
  restoreSession?: boolean;
  restoreAgentHistory?: boolean;
}

/** A set member as it landed: its entry name and the id it landed under. */
export interface ImportedBoxMember {
  member: string;
  projectId: string;
}

/** `import_box_from_set`'s answer. */
export interface ImportBoxResult {
  box: ProjectBox;
  /** The projects joined a box of that name already here; none of its own
   * state was applied. */
  joinedExisting: boolean;
  folder: string | null;
  files: number;
  tabsRestored: number;
  tabsDowngraded: number;
  agentFiles: number;
  /** Machine tokens, worded as `transfer.boxNote.*`. */
  notes: string[];
}

/** `inspect_project_bundle` — a picked file is one project or a set. */
export type InspectedBundle =
  | { kind: "project"; info: BundleInfo }
  | { kind: "set"; set: SetInfo };

/** `import_project_export`'s answer. */
export interface ImportBundleResult {
  entry: ProjectEntry;
  directory: string;
  mirror?: string | null;
  files: number;
  tabsRestored: number;
  /** Tabs the sanitizer downgraded to a plain shell (unknown command). */
  tabsDowngraded: number;
  newId: boolean;
  boxesJoined: string[];
  boxesMissing: string[];
  /** Agent-conversation files restored into the project's agent homes. */
  agentFiles: number;
  notes: string[];
}
