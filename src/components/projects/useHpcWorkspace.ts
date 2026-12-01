/**
 * The state behind the **cluster workspace** choice, shared by the HPC pipeline
 * wizard and New project → Remote (`HpcWorkspaceFields` renders it): the probe for
 * the workspace tooling, the caller's workspaces, the chosen one and layout, the
 * home anchor, and what runs on the host once the project exists (`finish`).
 *
 * Everything read from a host carries that host's key and is dropped from view the
 * moment the sign-in points elsewhere, so a workspace picked on one machine can
 * never become the root of a project on another.
 */
import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  defaultAnchorRel,
  defaultFilesystem,
  sameWorkspace,
  scratchCandidates,
  setProjectHpc,
  wsAllocate,
  wsAnchor,
  wsAvailable,
  wsLink,
  wsList,
  wsTargetForHost,
  type HpcAnchor,
  type HpcInfo,
  type HpcWorkspace,
  type HpcWsInfo,
  type ScratchCandidate,
} from "../../lib/remote/hpc/hpcWorkspace";
import { joinRemotePath } from "../../lib/projects/scaffold";
import { useT } from "../../lib/i18n";
import { resolveLocalMirror, resolveProjectDirectory, type ProjectEntry } from "../../types";

/** Where the project's tree lives on the host once a workspace is chosen.
 *  `in-workspace` (the default) makes the workspace the project's remote root, so
 *  everything synced lands on the parallel filesystem; `link` keeps the project in
 *  the browsed folder (usually `$HOME`) and symlinks the workspace in for the
 *  host's own tools — see `linkedWorkspaceCaveat`. */
export type WsLayout = "in-workspace" | "link";

/** The folders the "create data/ and results/" box makes in the project's root. */
const PROJECT_FOLDERS = ["data", "results"];

const NO_TOOLING: HpcWsInfo = { available: false, filesystems: [] };

interface OfHost<T> {
  key: string;
  value: T;
}

export interface HpcWorkspaceOutcome {
  /** What the project records; `null` = nothing to record. */
  hpc: HpcInfo | null;
  anchor: HpcAnchor | null;
  linkedAt: string;
  /** Steps that failed, as shown to the user. None undoes the created project. */
  errors: string[];
}

export function useHpcWorkspace({
  enabled,
  conn,
  password,
  safeName,
  scratch: wantScratch = false,
  anchorWithoutWorkspace = false,
  emptyFolder = false,
}: {
  /** Ask the host at all. */
  enabled: boolean;
  conn: { user?: string | null; host: string; port?: number | null } | null;
  password: string;
  safeName: string;
  /** Without workspace tooling, ask the host where its big filesystem is. */
  scratch?: boolean;
  /** Set the home anchor up even where no workspace was chosen. */
  anchorWithoutWorkspace?: boolean;
  /** The project's folder must stay empty (a clone lands in it). */
  emptyFolder?: boolean;
}) {
  const t = useT();
  const user = conn?.user ?? undefined;
  const host = conn?.host;
  const port = conn?.port ?? undefined;
  const key = host ? `${user ?? ""}@${host}:${port ?? ""}` : "";
  const target = useMemo(
    () => (host ? wsTargetForHost({ user, host, port }, password) : null),
    [user, host, port, password],
  );

  const [infoOf, setInfoOf] = useState<OfHost<HpcWsInfo> | null>(null);
  const [listOf, setListOf] = useState<OfHost<HpcWorkspace[]> | null>(null);
  const [scratchOf, setScratchOf] = useState<OfHost<ScratchCandidate[]> | null>(null);
  const [workspaceOf, setWorkspaceOf] = useState<OfHost<HpcWorkspace | null> | null>(null);
  const [scratchRootOf, setScratchRootOf] = useState<OfHost<ScratchCandidate | null> | null>(null);
  const [filesystemOf, setFilesystemOf] = useState<OfHost<string> | null>(null);
  const [errorOf, setErrorOf] = useState<OfHost<string> | null>(null);
  const [loading, setLoading] = useState(false);
  const [allocating, setAllocating] = useState(false);
  // `null` = not edited: follows the project's name.
  const [wsName, setWsName] = useState<string | null>(null);
  const [days, setDays] = useState("30");
  const [mail, setMail] = useState("");
  const [reminder, setReminder] = useState("7");
  const [layout, setLayout] = useState<WsLayout>("in-workspace");
  const [linkName, setLinkName] = useState("data");
  const [anchorOn, setAnchorOn] = useState(true);
  const [anchorRel, setAnchorRel] = useState("");
  const [foldersOn, setFoldersOn] = useState(false);

  const here = <T,>(of: OfHost<T> | null): T | undefined => (of && of.key === key ? of.value : undefined);
  const info = here(infoOf) ?? null;
  const available = info?.available === true;
  const existing = here(listOf) ?? [];
  const scratch = here(scratchOf) ?? [];
  const workspace = (available && here(workspaceOf)) || null;
  const scratchRoot = (!available && here(scratchRootOf)) || null;
  const filesystem = here(filesystemOf) ?? defaultFilesystem(info) ?? "";
  const error = here(errorOf) ?? "";
  const id = (wsName ?? safeName).trim();
  // A link would put something in a folder that has to stay empty.
  const effectiveLayout: WsLayout = emptyFolder ? "in-workspace" : layout;
  const inWorkspace = workspace !== null && effectiveLayout === "in-workspace";
  /** The folder the project's own folder is made in; `null` = the browsed one. */
  const root = (inWorkspace ? workspace.path : (scratchRoot?.path ?? "")).replace(/\/+$/, "") || null;
  const canMakeFolders = root !== null && !emptyFolder;

  useEffect(() => {
    if (!enabled || !target) return;
    let cancelled = false;
    void wsAvailable(target)
      .then((value) => {
        if (!cancelled) setInfoOf({ key, value: value ?? NO_TOOLING });
      })
      .catch(() => {
        if (!cancelled) setInfoOf({ key, value: NO_TOOLING });
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, target, key]);

  // The user's existing workspaces: one may already be the right home for this
  // project (allocating a second one for the same data is the common mistake).
  useEffect(() => {
    if (!enabled || !available || !target) return;
    let cancelled = false;
    setLoading(true);
    void wsList(target)
      .then((list) => {
        if (!cancelled) setListOf({ key, value: list ?? [] });
      })
      .catch((err) => {
        if (!cancelled) setErrorOf({ key, value: String(err) });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      setLoading(false);
    };
  }, [enabled, available, target, key]);

  // A cluster with no workspace tooling still has a big filesystem: ask it where
  // (only then; at a workspace site the workspace *is* the answer).
  const askScratch = wantScratch && info !== null && !available;
  useEffect(() => {
    if (!enabled || !askScratch || !target) return;
    let cancelled = false;
    void scratchCandidates(target)
      .then((value) => {
        if (!cancelled) setScratchOf({ key, value: value ?? [] });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled, askScratch, target, key]);

  const allocate = async () => {
    if (!target) return;
    setErrorOf(null);
    setAllocating(true);
    try {
      const ws = await wsAllocate(target, {
        id,
        days: Number(days) || 0,
        filesystem: filesystem.trim() || undefined,
        mail: mail.trim() || undefined,
        reminderDays: Number(reminder) || undefined,
      });
      setWorkspaceOf({ key, value: ws });
      setListOf((cur) => ({
        key,
        value: [ws, ...(cur?.key === key ? cur.value : []).filter((w) => !sameWorkspace(w, ws))],
      }));
    } catch (err) {
      setErrorOf({ key, value: String(err) });
    } finally {
      setAllocating(false);
    }
  };

  /** Set up the host side of a project that was just created, and record its
   *  workspace on it. Every step is best-effort; the *record* is what makes an
   *  expiry survivable (`ws_restore` is keyed by the workspace name), so it is
   *  written even when another step failed. */
  const finish = async (project: ProjectEntry): Promise<HpcWorkspaceOutcome> => {
    const out: HpcWorkspaceOutcome = { hpc: null, anchor: null, linkedAt: "", errors: [] };
    const projectRoot = project.remote?.remote_path ?? "";
    if (!target || !host) return out;
    const mkdir = (path: string) =>
      invoke("ssh_mkdir", { user: user ?? null, host, port: port ?? null, password: password || null, path });

    if (workspace && !inWorkspace) {
      try {
        // Creating the project makes its folder only as far as key auth goes.
        if (projectRoot) await mkdir(projectRoot);
        out.linkedAt = await wsLink(resolveProjectDirectory(project), workspace.path, linkName);
      } catch (err) {
        out.errors.push(t("hpcWorkspace.linkFailed", { error: String(err) }));
      }
    }

    if (foldersOn && canMakeFolders && projectRoot) {
      try {
        for (const name of PROJECT_FOLDERS) await mkdir(joinRemotePath(projectRoot, name));
      } catch (err) {
        out.errors.push(t("hpcWorkspace.foldersFailed", { error: String(err) }));
      }
    }

    const rel = anchorRel || defaultAnchorRel(safeName);
    if (anchorOn && (workspace || scratchRoot || anchorWithoutWorkspace)) {
      try {
        out.anchor = await wsAnchor(target, {
          anchorRel: rel,
          // At a site with no workspace tooling the link points at the big
          // filesystem the host nominated: the same short way back to the data.
          workspacePath: workspace?.path ?? scratchRoot?.path,
          workspaceId: workspace?.id,
          projectName: project.name,
          // The record names the folder holding the durable copy.
          mirrorPath: resolveLocalMirror(project) ?? undefined,
          makeLogs: true,
        });
      } catch (err) {
        out.errors.push(t("hpcWorkspace.anchorFailed", { error: String(err) }));
      }
    }

    if (workspace || scratchRoot || out.anchor) {
      const hpc: HpcInfo = {
        // A site filesystem has no workspace *id*: recording one would send
        // Extend/expiry looking for an allocation that does not exist.
        workspace_id: workspace?.id,
        workspace_path: workspace?.path ?? scratchRoot?.path,
        filesystem: workspace?.filesystem,
        anchor_dir: out.anchor?.dir,
        anchor_rel: out.anchor ? rel : undefined,
        logs_dir: out.anchor?.logs_dir,
      };
      try {
        await setProjectHpc(project.id, hpc);
        out.hpc = hpc;
      } catch (err) {
        out.errors.push(t("hpcWorkspace.recordFailed", { error: String(err) }));
      }
    }
    return out;
  };

  return {
    info,
    available,
    existing,
    scratch,
    workspace,
    setWorkspace: (value: HpcWorkspace | null) => setWorkspaceOf({ key, value }),
    scratchRoot,
    setScratchRoot: (value: ScratchCandidate | null) => setScratchRootOf({ key, value }),
    filesystem,
    setFilesystem: (value: string) => setFilesystemOf({ key, value }),
    error,
    loading,
    allocating,
    allocate,
    id,
    wsName: wsName ?? safeName,
    setWsName,
    days,
    setDays,
    mail,
    setMail,
    reminder,
    setReminder,
    layout: effectiveLayout,
    setLayout,
    linkName,
    setLinkName,
    anchorOn,
    setAnchorOn,
    anchorRel: anchorRel || defaultAnchorRel(safeName),
    setAnchorRel,
    foldersOn,
    setFoldersOn,
    canMakeFolders,
    emptyFolder,
    inWorkspace,
    root,
    finish,
  };
}

export type HpcWorkspaceState = ReturnType<typeof useHpcWorkspace>;
