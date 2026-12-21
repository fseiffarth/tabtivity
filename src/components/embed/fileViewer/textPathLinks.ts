import { useCallback, useEffect, useMemo, useState } from "react";
import { useFileSource, usePaneVisible } from "../../../lib/files/fileAccess";
import { useProjectsStore } from "../../../stores/projects";
import { useSettingsStore } from "../../../stores/settings";
import { useEditorJumpStore } from "../../../stores/viewers/editorJump";
import { resolveProjectDirectory } from "../../../types";
import { basename, dirname, relativePathWithin, resolvePath } from "../../../lib/paths";
import { disabledViewers, internalViewerFor, type FileEntry } from "../../../lib/viewers/fileUtils";
import { findPathCandidates, isLinkable, resolvePathCandidates, type PathCandidate } from "../../../lib/terminal/pathLinks";
import { openProjectFilesTab } from "../../../lib/tabs/openProjectFilesTab";
import { useT } from "../../../lib/i18n";
import { openLinkedFile } from "./openLinked";

/** Wait after the last edit before looking the paths up again. */
const RESOLVE_DEBOUNCE_MS = 400;
/** The most paths one backend call answers (`resolve_text_paths`' cap). */
const ASK_CHUNK = 256;
/** The most distinct paths one pass looks up; a longer list waits for the next. */
const MAX_PATHS_PER_PASS = 2048;
/** Text past this is not scanned: a log of megabytes is no document. */
const MAX_SCAN_CHARS = 2_000_000;

const NO_LINKS: ReadonlyMap<string, FileEntry> = new Map();

/**
 * Open a Markdown link's target when it is a folder (`[parts](stl/v4_1)`): a
 * Files (Project) tab on it, like a folder path the text names. Resolves
 * true when it opened one; false for a file, a path outside the file's folder
 * and project, or a file read over SFTP — the caller then opens the target
 * as a file. Looked up through `resolve_text_paths`, so the same confinement
 * as the text's path links applies.
 */
export function useOpenFolderLink(path: string, projectId: string | null): (target: string) => Promise<boolean> {
  const t = useT();
  const remoteSource = useFileSource() === "remote";
  const projectDir = useProjectsStore((s) => {
    const project = projectId ? s.projects.find((p) => p.id === projectId) : undefined;
    return project && !project.remote ? resolveProjectDirectory(project) : "";
  });
  const fileDir = dirname(path);
  return useCallback(
    async (target: string) => {
      if (remoteSource || !projectDir) return false;
      const bases = [fileDir, projectDir].filter((b, i, all) => !!b && all.indexOf(b) === i);
      const entry = (await resolvePathCandidates(bases, [target])).get(target);
      if (!entry?.is_dir) return false;
      const rel = relativePathWithin(projectDir, entry.path);
      if (rel === null) return false;
      openProjectFilesTab(t, projectDir, rel, projectId ?? undefined);
      return true;
    },
    [remoteSource, projectDir, fileDir, projectId, t],
  );
}

/**
 * File paths written in a document's text (`Scripts/Setup.ps1`, `src/a.ts:120`)
 * as links, for the markdown preview and the text editor — the agent chat's
 * path links (`lib/terminal/pathLinks`) applied to a file's own text.
 *
 * A path is looked up against the file's own folder, then its project's
 * (`resolve_text_paths`: never outside those, never through the project's own
 * state folder); `./`/`../` paths are taken from the file's folder, so a doc in
 * `docs/` can name `../src/a.ts`. Only a path that exists and opens in an
 * in-app viewer (`isLinkable`) becomes a link: the text is a project file, so
 * attacker-controlled, and a link never runs anything or leaves the app. A
 * file read over SFTP (`useFileSource() === "remote"`) gets no links: its paths
 * name the remote host's files.
 */
export function useTextPathLinks(opts: {
  enabled: boolean;
  text: string;
  path: string;
  projectId: string | null;
  tabKey?: string;
}) {
  const { enabled, text, path, projectId, tabKey } = opts;
  const t = useT();
  const visible = usePaneVisible();
  const remoteSource = useFileSource() === "remote";
  const projectDir = useProjectsStore((s) => {
    const project = projectId ? s.projects.find((p) => p.id === projectId) : undefined;
    return project && !project.remote ? resolveProjectDirectory(project) : "";
  });
  const viewerPrefs = useSettingsStore((s) => s.settings?.viewer_prefs);
  const disabled = useMemo(() => disabledViewers(viewerPrefs), [viewerPrefs]);
  const fileDir = dirname(path);
  const bases = useMemo(
    () => [fileDir, projectDir].filter((b, i, all) => !!b && all.indexOf(b) === i),
    [fileDir, projectDir],
  );
  const active = enabled && !remoteSource && bases.length > 0;
  const [links, setLinks] = useState<ReadonlyMap<string, FileEntry>>(NO_LINKS);

  useEffect(() => {
    if (!active) {
      setLinks((prev) => (prev.size ? NO_LINKS : prev));
      return;
    }
    if (!visible) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        // The path as written → the path the backend is asked for: a `./` or
        // `../` path is resolved from the file's folder into an absolute one,
        // which the backend still confines to the bases.
        const asked = new Map<string, string>();
        for (const c of findPathCandidates(text.slice(0, MAX_SCAN_CHARS))) {
          if (asked.size >= MAX_PATHS_PER_PASS) break;
          if (asked.has(c.path)) continue;
          asked.set(c.path, /^\.{1,2}[\\/]/u.test(c.path) ? resolvePath(fileDir, c.path) : c.path);
        }
        const wanted = [...new Set(asked.values())];
        const found = new Map<string, FileEntry>();
        for (let i = 0; i < wanted.length; i += ASK_CHUNK) {
          const part = await resolvePathCandidates(bases, wanted.slice(i, i + ASK_CHUNK));
          if (cancelled) return;
          for (const [k, v] of part) found.set(k, v);
        }
        const next = new Map<string, FileEntry>();
        for (const [written, ask] of asked) {
          const entry = found.get(ask);
          if (entry && isLinkable(entry, projectDir, disabled)) next.set(written, entry);
        }
        setLinks((prev) => (sameLinks(prev, next) ? prev : next));
      })();
    }, RESOLVE_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, visible, text, fileDir, bases, projectDir, disabled]);

  /** Open a found path: its viewer tab beside this one, at the line it
   *  named; a folder in a Files tab. */
  const open = useCallback(
    (written: string, at: { line?: number; column?: number } = {}) => {
      const entry = links.get(written);
      if (!entry) return;
      if (entry.is_dir) {
        const rel = relativePathWithin(projectDir, entry.path);
        if (projectDir && rel !== null) openProjectFilesTab(t, projectDir, rel, projectId ?? undefined);
        return;
      }
      const viewer = internalViewerFor(entry, disabled);
      if (!viewer) return;
      openLinkedFile(tabKey, fileDir, { path: entry.path, viewer, label: basename(entry.path) });
      if (at.line) useEditorJumpStore.getState().requestJump(entry.path, at.line, at.column ?? 0);
    },
    [links, projectDir, projectId, disabled, tabKey, fileDir, t],
  );

  /** The found paths of `source` as editor link ranges (`CodeEditor`'s
   *  `linkRanges`). */
  const linkRanges = useCallback(
    (source: string) =>
      links.size ? linkedCandidates(source, links).map((c) => ({ start: c.start, end: c.end })) : [],
    [links],
  );

  /** Follow the found path at `caret`, if one is there; false when none is. */
  const followAt = useCallback(
    (source: string, caret: number): boolean => {
      const hit = linkedCandidates(source, links).find((c) => caret >= c.start && caret <= c.end);
      if (!hit) return false;
      open(hit.path, { line: hit.line, column: hit.column });
      return true;
    },
    [links, open],
  );

  return { links, open, linkRanges, followAt };
}

function linkedCandidates(source: string, links: ReadonlyMap<string, FileEntry>): PathCandidate[] {
  if (!links.size) return [];
  return findPathCandidates(source.slice(0, MAX_SCAN_CHARS)).filter((c) => links.has(c.path));
}

function sameLinks(a: ReadonlyMap<string, FileEntry>, b: ReadonlyMap<string, FileEntry>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of b) if (a.get(k)?.path !== v.path || a.get(k)?.is_dir !== v.is_dir) return false;
  return true;
}
