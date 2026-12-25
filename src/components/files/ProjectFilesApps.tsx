import { rowStaysVisible, type WorkspaceCaps } from "../../lib/workspaceCaps";
import { IS_LINUX } from "../../lib/platform";
import { basename } from "../../lib/paths";
import { UntestedTag } from "../common/UntestedTag";
import { useT } from "../../lib/i18n";
import { CloseIcon, WindowIcon, MinusIcon } from "../common/icons/Icon";
import { SidePanelViewTitle } from "./SidePanelViewTitle";
import type { TrackedWindow } from "../../stores/windows";

/** The panel's Apps view: the apps opened from this scope, on a desktop that
 *  parks split by what a project switch does to each. */
export function AppsView({ scopedWindows, workspaceCaps, closeApp }: {
  scopedWindows: TrackedWindow[];
  workspaceCaps: WorkspaceCaps | null;
  closeApp: (id: string) => Promise<void>;
}) {
  const t = useT();
  // One app row: its window icon and name, then Close app (a live
  // process) or Remove from list (a row whose process is gone).
  const appRow = (w: (typeof scopedWindows)[number]) => (
    <div key={w.id} className="sp-row sp-row--plain apps-row">
      <span className="sp-row-main" title={w.exec}>
        <span className="apps-row-avatar" aria-hidden="true">
          {(basename(w.exec) || w.exec).charAt(0).toUpperCase() || <WindowIcon />}
        </span>
        <span className="sp-row-name apps-row-name">
          {basename(w.exec) || w.exec}
          {w.file && <span className="apps-row-file"> {basename(w.file)}</span>}
        </span>
      </span>
      <span className="sp-row-meta">
        <button
          type="button"
          className="btn-quiet apps-row-btn"
          onClick={() => closeApp(w.id)}
          title={t(w.pid > 0 ? "projectFilesView.closeAppTitle" : "projectFilesView.untrackTitle")}
          aria-label={t(w.pid > 0 ? "projectFilesView.closeAppTitle" : "projectFilesView.untrackTitle")}
        >
          {w.pid > 0 ? <CloseIcon /> : <MinusIcon />}
        </button>
      </span>
    </div>
  );
  // A desktop that parks splits the list by what a project switch does
  // to each row (`rowStaysVisible`); one that parks nothing, or gives no
  // usable answer, keeps the single list.
  const parks = workspaceCaps?.canPark === true;
  const staying = parks ? scopedWindows.filter((w) => rowStaysVisible(workspaceCaps, w.window_id) === "wayland") : [];
  const hidden = parks ? scopedWindows.filter((w) => rowStaysVisible(workspaceCaps, w.window_id) !== "wayland") : [];
  return (
    <div className="side-panel-scroll sp-list-view apps-view" style={{ flex: 1, overflowY: "auto" }}>
      <div className="sp-toolbar">
        <SidePanelViewTitle view="windows" />
        {scopedWindows.length > 0 && (
          <span className="sp-toolbar-meta">{t("projectFilesView.appsOpenMeta", { count: scopedWindows.length })}</span>
        )}
        <UntestedTag id="projectFilesView.7" />
      </div>
      {/* A desktop that parks nothing is said once for the list; a
          parking desktop under Wayland says once, under the section of
          the rows it still can't hide (no window id = not an XWayland
          window), why they stay. Linux only: the Windows/macOS backends
          always park, and an older backend or the browser client gives
          no usable answer (null → silence). */}
      {scopedWindows.length > 0 && workspaceCaps?.canPark === false && IS_LINUX && (
        <p className="sp-note">
          {t("projectFilesView.noParkingNote")} <UntestedTag id="projectFilesView.noParkingNote" />
        </p>
      )}
      {scopedWindows.length === 0 ? (
        <p className="sp-note">{t("projectFilesView.noOpenedWindows")}</p>
      ) : parks ? (
        <>
          {hidden.length > 0 && (
            <section className="apps-section" data-section="hidden">
              <div className="sp-head">
                <span>{t("projectFilesView.appsHiddenOnSwitch")}</span>
                <span className="sp-head-end">{hidden.length}</span>
              </div>
              {hidden.map(appRow)}
            </section>
          )}
          {staying.length > 0 && (
            <section className="apps-section" data-section="staying">
              <div className="sp-head">
                <span>{t("projectFilesView.appsStayOnScreen")}</span>
                <span className="sp-head-end">{staying.length}</span>
              </div>
              <p className="sp-note">
                {t("projectFilesView.waylandXwaylandOnly")} <UntestedTag id="projectFilesView.waylandStaysVisible" />
              </p>
              {staying.map(appRow)}
            </section>
          )}
        </>
      ) : (
        scopedWindows.map(appRow)
      )}
    </div>
  );
}
