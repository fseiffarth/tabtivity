import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import {
  formatBytes,
  projectColor,
  projectSegments,
  rankProjectSizes,
  sharePercent,
  type ProjectSizeItem,
} from "../../lib/projects/diskUsage";
import { useProjectsStore } from "../../stores/projects";
import { useRemoteStatusStore } from "../../stores/remote/remoteStatus";
import { useT } from "../../lib/i18n";
import { UntestedTag } from "../common/UntestedTag";
import type { ProjectEntry } from "../../types";

/**
 * The Disk Usage home screen's Projects section: how much disk every project's
 * folder takes, ranked, with a composition bar of their shares. A row opens the
 * pane's full scan of that project.
 *
 * Local projects are measured with `dir_size` (a symlink-skipping walk on a
 * blocking thread), two at a time, and only while the pane is visible. Remote
 * projects are never walked from here: on a host tagged HPC every recursive walk
 * needs the user's per-run confirmation, so a remote row only offers the pane's
 * own scan, which asks.
 */

/** Walks in flight at once. A project tree can be huge (`target/`, `node_modules`). */
const MAX_PARALLEL = 2;

/** Measured sizes by folder, kept across pane mounts for the app's lifetime so
 *  reopening the pane does not walk every project again. Refresh clears it. */
const sizeCache = new Map<string, number>();
/** Walks in flight by folder, shared by every open pane. */
const inflight = new Map<string, Promise<number>>();

function measure(dir: string): Promise<number> {
  const running = inflight.get(dir);
  if (running) return running;
  const walk = invoke<number>("dir_size", { projectDir: dir, relPath: "" })
    .then((size) => {
      sizeCache.set(dir, size);
      return size;
    })
    .finally(() => inflight.delete(dir));
  inflight.set(dir, walk);
  return walk;
}

type Measured = number | "failed";

function cached(dirs: readonly string[]): Record<string, Measured> {
  const out: Record<string, Measured> = {};
  for (const dir of dirs) {
    const size = sizeCache.get(dir);
    if (size !== undefined) out[dir] = size;
  }
  return out;
}

/** Sizes of `dirs`, measured while `visible`; a folder not yet in the result is
 *  still being measured. */
function useFolderSizes(dirs: readonly string[], visible: boolean) {
  const key = dirs.join("\n");
  const [sizes, setSizes] = useState<Record<string, Measured>>(() => cached(dirs));
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    if (!visible || !key) return;
    const all = key.split("\n");
    const todo = all.filter((dir) => !sizeCache.has(dir));
    setSizes(cached(all));
    let alive = true;
    let next = 0;
    const worker = async () => {
      while (alive && next < todo.length) {
        const dir = todo[next++];
        let result: Measured;
        try {
          result = await measure(dir);
        } catch {
          result = "failed";
        }
        if (alive) setSizes((prev) => ({ ...prev, [dir]: result }));
      }
    };
    for (let i = 0; i < MAX_PARALLEL; i++) void worker();
    return () => {
      alive = false;
    };
  }, [visible, key, epoch]);

  const refresh = useCallback(() => {
    for (const dir of key.split("\n")) sizeCache.delete(dir);
    setSizes({});
    setEpoch((e) => e + 1);
  }, [key]);

  return { sizes, refresh };
}

interface Row extends ProjectSizeItem {
  project: ProjectEntry;
  /** Local folder, or `host:path` for a remote project. */
  where: string;
  remote: boolean;
  state: "measured" | "pending" | "failed" | "remote";
}

interface Props {
  /** The pane's own project, marked in the list. */
  currentProjectId: string | null;
  /** List only `currentProjectId` (the pane inside a project); the root
   *  cockpit lists every project. */
  onlyCurrent?: boolean;
  visible: boolean;
  /** Open the pane's full scan of a project. `hostProjectId` is set for a scan
   *  that runs on a remote project's host. */
  onScan: (root: string, hostProjectId: string | null, label: string) => void;
}

export function ProjectSizes({ currentProjectId, onlyCurrent = false, visible, onScan }: Props) {
  const t = useT();
  const allProjects = useProjectsStore((s) => s.projects);
  const projects = useMemo(
    () => (onlyCurrent ? allProjects.filter((p) => p.id === currentProjectId) : allProjects),
    [allProjects, onlyCurrent, currentProjectId],
  );
  const sshByProject = useRemoteStatusStore((s) => s.byProject);

  const localDirs = useMemo(
    () =>
      projects
        .filter((p) => !p.remote && p.directory)
        .map((p) => p.directory as string)
        .filter((dir, i, all) => all.indexOf(dir) === i),
    [projects],
  );
  const { sizes, refresh } = useFolderSizes(localDirs, visible);

  const rows = useMemo(() => {
    const out: Row[] = [];
    for (const project of projects) {
      if (project.remote) {
        out.push({
          id: project.id,
          name: project.name,
          size: null,
          project,
          where: `${project.remote.host}:${project.remote.remote_path}`,
          remote: true,
          state: "remote",
        });
        continue;
      }
      if (!project.directory) continue;
      const measured = sizes[project.directory];
      out.push({
        id: project.id,
        name: project.name,
        size: typeof measured === "number" ? measured : null,
        project,
        where: project.directory,
        remote: false,
        state: measured === undefined ? "pending" : measured === "failed" ? "failed" : "measured",
      });
    }
    return rankProjectSizes(out);
  }, [projects, sizes]);

  const segments = useMemo(() => projectSegments(rows), [rows]);
  const total = segments.reduce((sum, seg) => sum + seg.size, 0);
  const largest = rows[0]?.size ?? 0;
  const local = rows.filter((r) => !r.remote);
  const pending = local.filter((r) => r.state === "pending").length;

  if (!rows.length) return null;

  return (
    <section className="du-projects" aria-labelledby="du-projects-title">
      <header className="du-projects-head">
        <h3 id="du-projects-title" className="du-projects-title">
          {onlyCurrent ? t("diskUsage.thisProject") : t("diskUsage.projectsTitle")}{" "}
          <UntestedTag id="diskUsage.projectsTitle" />
        </h3>
        <span className="du-projects-summary">
          {onlyCurrent
            ? ""
            : pending > 0
            ? t("diskUsage.projectsMeasuring", {
                done: (local.length - pending).toLocaleString(),
                count: local.length.toLocaleString(),
              })
            : t("diskUsage.projectsTotal", {
                size: formatBytes(total),
                count: local.length.toLocaleString(),
              })}
        </span>
        <button
          className="du-btn"
          onClick={refresh}
          disabled={pending > 0}
          title={onlyCurrent ? t("diskUsage.projectRefreshTitle") : t("diskUsage.projectsRefreshTitle")}
        >
          {t("diskUsage.projectsRefresh")}
        </button>
      </header>

      {!onlyCurrent && (
      <div
        className="du-stack"
        role="img"
        aria-label={t("diskUsage.projectsShareLabel", { size: formatBytes(total) })}
      >
        {segments.map((seg) => {
          const row = seg.id ? rows.find((r) => r.id === seg.id) : null;
          const pct = sharePercent(seg.size, total).toFixed(1);
          return (
            <span
              key={seg.id ?? "others"}
              className="du-stack-seg"
              style={{ flexGrow: seg.size, background: seg.color }}
              title={
                row
                  ? `${row.name} · ${formatBytes(seg.size)} · ${pct}%`
                  : `${t("diskUsage.moreCount", { count: seg.count })} · ${formatBytes(seg.size)} · ${pct}%`
              }
            />
          );
        })}
      </div>
      )}

      <ol className="du-project-list">
        {rows.map((row, rank) => {
          const connected = sshByProject[row.id]?.ssh === "connected";
          const disabled = row.remote ? !connected : row.state === "failed";
          const scan = () =>
            row.remote
              ? onScan(row.project.remote?.remote_path ?? "", row.id, row.name)
              : onScan(row.where, null, row.name);
          const color = row.size !== null ? projectColor(rank) : undefined;
          return (
            <li key={row.id}>
              <button
                className={`du-project-row ${row.state}`}
                disabled={disabled}
                onClick={scan}
                title={disabled ? undefined : t("diskUsage.projectsScanTitle", { name: row.name })}
              >
                <span className="du-project-swatch" style={color ? { background: color } : undefined} />
                <span className="du-project-text">
                  <span className="du-project-name">
                    {row.name}
                    {row.id === currentProjectId && !onlyCurrent && (
                      <span className="du-project-chip">{t("diskUsage.thisProject")}</span>
                    )}
                  </span>
                  <span className="du-project-path">{row.where}</span>
                </span>
                {row.state === "measured" && row.size !== null ? (
                  <>
                    <span className="du-project-bar">
                      <span
                        className="du-project-bar-fill"
                        style={{ width: `${sharePercent(row.size, largest)}%`, background: color }}
                      />
                    </span>
                    <span className="du-project-size">{formatBytes(row.size)}</span>
                    <span className="du-project-share">
                      {sharePercent(row.size, total).toFixed(total > 0 && row.size / total < 0.1 ? 1 : 0)}%
                    </span>
                  </>
                ) : (
                  <span className="du-project-note">
                    {row.state === "pending"
                      ? t("diskUsage.projectsMeasuringOne")
                      : row.state === "failed"
                        ? t("diskUsage.projectsUnavailable")
                        : connected
                          ? t("diskUsage.projectsRemoteScan", { host: row.project.remote?.host ?? "" })
                          : t("diskUsage.connectToScan")}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
