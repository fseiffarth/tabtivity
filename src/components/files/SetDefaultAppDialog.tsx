import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useT } from "../../lib/i18n";
import { patchDefaultApps } from "../../lib/defaultApps";
import { ErrorNote } from "../common/ErrorNote";
import { UntestedTag } from "../common/UntestedTag";
import { FolderIcon, SearchIcon } from "../common/icons/Icon";
import { DialogShell } from "../common/PromptDialogs";

interface InstalledApp {
  name: string;
  exec: string;
  icon: string | null;
}

type Scope = "project" | "global";

interface Props {
  /** File extension including the leading dot, e.g. ".blend". */
  ext: string;
  /** File name, for the dialog heading. */
  fileName: string;
  /** The project whose map the project scope edits; null disables that scope. */
  projectId: string | null;
  onClose: () => void;
}

/**
 * Whether an installed-app row corresponds to the current exec: true when the
 * exec is exactly the app's command, or that command followed by extra args — a
 * multi-word invocation such as a sharun AppImage's binary selector
 * (`/opt/…AppImage kicad <file>`) or a Flatpak launcher line. Keeps such a
 * working exec highlighted, and lets a re-select preserve its trailing args
 * instead of stripping them back to the bare `.desktop` value.
 */
export function execMatchesApp(exec: string, appExec: string): boolean {
  const e = exec.trim().split(/\s+/).filter(Boolean);
  const a = appExec.trim().split(/\s+/).filter(Boolean);
  if (a.length === 0 || a.length > e.length) return false;
  return a.every((token, i) => token === e[i]);
}

/** Icon lookups in flight at once: enough to fill a screen of rows quickly,
 *  few enough that a fast scroll does not queue the whole list. */
const ICON_CONCURRENCY = 4;
/** Rows resolved up front where the list cannot report what is on screen. */
const ICON_FALLBACK_ROWS = 40;

/**
 * Assign the default app for a file extension, scoped to this project or set
 * globally. A project-scoped mapping overrides the global one for that project
 * (matching the backend's resolution precedence). The search box lists installed
 * applications (parsed from .desktop entries); a manual exec field and a native
 * file picker cover apps not on the list.
 *
 * Icons resolve only for the rows on screen, a few at a time: asking for every
 * installed app's icon at once is what froze the window while the backend
 * walked the icon themes.
 */
export function SetDefaultAppDialog({ ext, fileName, projectId, onClose }: Props) {
  const t = useT();
  const [scope, setScope] = useState<Scope>(projectId ? "project" : "global");
  // null while the scan runs: an empty list then is "loading", not "no apps".
  const [apps, setApps] = useState<InstalledApp[] | null>(null);
  const [icons, setIcons] = useState<Record<string, string | null>>({});
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [exec, setExec] = useState("");
  const [globalApps, setGlobalApps] = useState<Record<string, string>>({});
  const [projectApps, setProjectApps] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Once the user picks a scope themselves, stop auto-selecting it.
  const userPickedScope = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    invoke<InstalledApp[]>("list_installed_apps")
      .then((list) => alive && setApps(list))
      .catch((e) => {
        if (!alive) return;
        setApps([]);
        setError(String(e));
      });
    invoke<Record<string, string>>("get_default_apps")
      .then((map) => alive && setGlobalApps(map))
      .catch(() => alive && setGlobalApps({}));
    // The project map comes from the trusted registry, never the in-folder
    // project.json (writable by agents, containers, git pulls).
    if (projectId) {
      invoke<Record<string, string>>("get_project_default_apps", { projectId })
        .then((map) => alive && setProjectApps(map))
        .catch(() => alive && setProjectApps({}));
    }
    return () => {
      alive = false;
    };
  }, [projectId]);

  // Open in whichever scope already maps this extension, so reopening the dialog
  // surfaces the saved value instead of an empty project-scope field (a mapping
  // saved Global would otherwise be invisible while the default scope is
  // "project"). Project wins over global, matching the resolution precedence.
  // Deferred to the maps loading, and disabled once the user picks a scope.
  useEffect(() => {
    if (userPickedScope.current) return;
    if (projectId && projectApps[ext]) setScope("project");
    else if (globalApps[ext]) setScope("global");
  }, [ext, projectId, projectApps, globalApps]);

  const current = scope === "project" ? projectApps[ext] : globalApps[ext];

  // Seed the exec field with whatever the chosen scope currently maps this
  // extension to, so the dialog opens showing the present value.
  useEffect(() => {
    setExec(current ?? "");
  }, [current]);

  const filtered = useMemo(() => {
    const list = apps ?? [];
    const q = deferredQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (a) => a.name.toLowerCase().includes(q) || a.exec.toLowerCase().includes(q),
    );
  }, [apps, deferredQuery]);

  // ── Icons: a small queue fed by the rows that scroll into view ──
  const byExec = useMemo(() => new Map((apps ?? []).map((a) => [a.exec, a])), [apps]);
  const requested = useRef(new Set<string>());
  const queue = useRef<InstalledApp[]>([]);
  const inFlight = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const pump = useCallback(() => {
    while (inFlight.current < ICON_CONCURRENCY && queue.current.length > 0) {
      const app = queue.current.shift()!;
      inFlight.current += 1;
      invoke<string | null>("resolve_app_icon", { exec: app.exec, icon: app.icon })
        .catch(() => null)
        .then((url) => {
          inFlight.current -= 1;
          if (!mounted.current) return;
          setIcons((prev) => ({ ...prev, [app.exec]: url }));
          pump();
        });
    }
  }, []);

  const want = useCallback(
    (app: InstalledApp) => {
      if (requested.current.has(app.exec)) return;
      requested.current.add(app.exec);
      queue.current.push(app);
      pump();
    },
    [pump],
  );

  // A row that leaves the screen before its turn gives its place back, so the
  // queue only ever holds what the user can see.
  const unwant = useCallback((execKey: string) => {
    const i = queue.current.findIndex((a) => a.exec === execKey);
    if (i < 0) return;
    queue.current.splice(i, 1);
    requested.current.delete(execKey);
  }, []);

  useEffect(() => {
    const list = listRef.current;
    if (!list || filtered.length === 0) return;
    if (typeof IntersectionObserver === "undefined") {
      filtered.slice(0, ICON_FALLBACK_ROWS).forEach(want);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const key = (entry.target as HTMLElement).dataset.exec;
          if (!key) continue;
          if (entry.isIntersecting) {
            const app = byExec.get(key);
            if (app) want(app);
          } else {
            unwant(key);
          }
        }
      },
      { root: list, rootMargin: "120px 0px" },
    );
    list.querySelectorAll<HTMLElement>("[data-exec]").forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  }, [filtered, byExec, want, unwant]);

  const otherScopeValue = scope === "project" ? globalApps[ext] : undefined;

  const chooseExecutable = async () => {
    const picked = await open({ directory: false, multiple: false });
    if (typeof picked === "string") setExec(picked);
  };

  // Select an installed app. Preserve a working multi-word exec when the user
  // re-selects the same app it already resolves to — clicking KiCad must not
  // strip the `kicad` binary selector its sharun AppImage needs to open a file.
  const pickApp = (appExec: string) => {
    setExec((prev) => (execMatchesApp(prev, appExec) ? prev : appExec));
  };

  const pickScope = (next: Scope) => {
    userPickedScope.current = true;
    setScope(next);
  };

  const save = async (nextExec: string | null) => {
    setBusy(true);
    setError(null);
    try {
      if (scope === "global") {
        // One entry, not the whole map: another window or the phone saving
        // meanwhile keeps its entries (headless owner plan, H1b).
        const next = { ...globalApps };
        if (nextExec) next[ext] = nextExec;
        else delete next[ext];
        await patchDefaultApps(nextExec ? { set: { [ext]: nextExec } } : { remove: [ext] }, () => next);
      } else {
        if (!projectId) throw new Error(t("setDefaultApp.errNoProjectFile"));
        const map = { ...projectApps };
        if (nextExec) map[ext] = nextExec;
        else delete map[ext];
        await invoke("set_project_default_apps", { projectId, defaultApps: map });
      }
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  const canSave = !busy && !!exec.trim();

  return (
    <DialogShell
      frame="project-dialog"
      className="set-default-app-dialog"
      title={<>{t("setDefaultApp.title", { ext })} <UntestedTag id="setDefaultApp.patch" /> <UntestedTag id="setDefaultApp.picker" /></>}
      onDismiss={onClose}
      closeDisabled={busy}
    >
      <div className="project-dialog-path">
        {t("setDefaultApp.bodyPre")} <strong>{fileName}</strong> {t("setDefaultApp.bodyMid")}{" "}
        <code>{ext}</code> {t("setDefaultApp.bodyPost")}
      </div>

      <div className="set-default-app-scope">
        <div className="seg" role="group" aria-label={t("setDefaultApp.scopeLabel")}>
          <button
            type="button"
            className={scope === "project" ? "active" : ""}
            aria-pressed={scope === "project"}
            disabled={!projectId}
            title={projectId ? undefined : t("common.noProjectSelected")}
            onClick={() => pickScope("project")}
          >
            {t("setDefaultApp.thisProjectOnly")}
          </button>
          <button
            type="button"
            className={scope === "global" ? "active" : ""}
            aria-pressed={scope === "global"}
            onClick={() => pickScope("global")}
          >
            {t("setDefaultApp.globalAllProjects")}
          </button>
        </div>
        {current && (
          <span className="set-default-app-current">
            <span className="set-default-app-current-label">{t("setDefaultApp.current")}</span>
            <code title={current}>{current}</code>
            <button
              type="button"
              className="btn-quiet is-danger"
              disabled={busy}
              onClick={() => void save(null)}
              title={t("setDefaultApp.removeMappingTitle")}
            >
              {t("setDefaultApp.clear")}
            </button>
          </span>
        )}
      </div>
      {scope === "project" && otherScopeValue && (
        <div className="project-dialog-path">
          {t("setDefaultApp.overridesPre")}
          <code>{otherScopeValue}</code>
          {t("setDefaultApp.overridesPost")}
        </div>
      )}

      <div className="set-default-app-search">
        <SearchIcon />
        <input
          type="text"
          placeholder={t("setDefaultApp.searchPlaceholder")}
          aria-label={t("setDefaultApp.searchPlaceholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Enter takes the top match, so "lib<Enter>" is a whole pick.
            if (e.key === "Enter" && filtered.length > 0) {
              e.preventDefault();
              pickApp(filtered[0].exec);
            }
          }}
          autoFocus
        />
      </div>
      <div className="set-default-app-list" ref={listRef} role="listbox" aria-busy={apps === null}>
        {apps === null ? (
          <div className="settings-empty">{t("setDefaultApp.loadingApps")}</div>
        ) : filtered.length === 0 ? (
          <div className="settings-empty">{t("setDefaultApp.noMatchingApps")}</div>
        ) : (
          filtered.map((a) => {
            const selected = execMatchesApp(exec, a.exec);
            const icon = icons[a.exec];
            return (
              <button
                type="button"
                role="option"
                aria-selected={selected}
                key={`${a.exec}:${a.name}`}
                data-exec={a.exec}
                className={`set-default-app-row${selected ? " selected" : ""}`}
                onClick={() => pickApp(a.exec)}
                onDoubleClick={() => void save(a.exec)}
                title={a.exec}
              >
                {icon ? (
                  <img className="set-default-app-icon" src={icon} alt="" />
                ) : (
                  <span className="set-default-app-icon set-default-app-icon-placeholder" aria-hidden>
                    {a.name.trim().charAt(0).toUpperCase()}
                  </span>
                )}
                <span className="set-default-app-text">
                  <span className="set-default-app-name">{a.name}</span>
                  <span className="set-default-app-exec">{a.exec}</span>
                </span>
              </button>
            );
          })
        )}
      </div>

      <label>
        {t("setDefaultApp.commandLabel")}
        <span className="set-default-app-manual">
          <input
            value={exec}
            placeholder={t("setDefaultApp.execPlaceholder")}
            onChange={(e) => setExec(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canSave) {
                e.preventDefault();
                void save(exec.trim());
              }
            }}
          />
          <button
            type="button"
            className="settings-btn icon"
            onClick={() => void chooseExecutable()}
            title={t("setDefaultApp.browseTitle")}
            aria-label={t("setDefaultApp.browseTitle")}
          >
            <FolderIcon />
          </button>
        </span>
      </label>

      {error && <ErrorNote className="settings-error" error={error} />}

      <div className="project-dialog-actions">
        <button type="button" className="settings-btn" onClick={onClose} disabled={busy}>
          {t("common.cancel")}
        </button>
        <button type="button" className="btn-primary" disabled={!canSave} onClick={() => void save(exec.trim())}>
          {t("common.save")}
        </button>
      </div>
    </DialogShell>
  );
}
