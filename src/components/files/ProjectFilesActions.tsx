import type { Dispatch, SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { useT } from "../../lib/i18n";
import { CheckIcon, RefreshIcon, SearchIcon, PlusIcon } from "../common/icons/Icon";
import { isServerClient } from "../../lib/transport/linkState";
import type { ProjectBox } from "../../types";
import type { useImportDrop } from "./importDrop";

/** The Files view's actions, at the right end of its one toolbar row (the
 *  tree draws the row: breadcrumb and folder total on its left), in the dock
 *  as in the Files tab. The search fold and ↻ act on the tree, which is only
 *  mounted in this view; the + menu (import, open in the file manager, the
 *  Downloads section) acts on the browsed folder. Same chrome as every other
 *  toolbar button — see `toolbar-btn`. */
export function ProjectFilesActions({
  projectDir, folder, activeBox, hostPinned, importDrop, searchOpen, setSearchOpen, setRefreshNonce,
  importMenu, setImportMenu, showDownloads, setShowDownloads,
}: {
  projectDir: string;
  folder: string;
  activeBox: ProjectBox | null;
  hostPinned: boolean;
  importDrop: ReturnType<typeof useImportDrop>;
  searchOpen: boolean;
  setSearchOpen: Dispatch<SetStateAction<boolean>>;
  setRefreshNonce: Dispatch<SetStateAction<number>>;
  /** Where the + menu is open; the panel's, so it outlives this row. */
  importMenu: { x: number; y: number } | null;
  setImportMenu: (menu: { x: number; y: number } | null) => void;
  showDownloads: boolean;
  setShowDownloads: (shown: boolean) => void;
}) {
  const t = useT();
  const openInOsBrowser = () => {
    if (!projectDir) return;
    const sub = folder.replace(/^\/+|\/+$/g, "");
    const path = sub ? `${projectDir.replace(/\/+$/, "")}/${sub}` : projectDir;
    invoke("open_in_file_manager", { path }).catch((e) => console.error("open_in_file_manager", e));
  };

  // The browser client has no file manager of the server's to open.
  const canOpenInOsBrowser = !!projectDir && !hostPinned && !isServerClient();
  const plusMenuHasRows = importDrop.canImport || canOpenInOsBrowser || (!activeBox && !!projectDir);
  return (
    <>
      <button
        type="button"
        className={`toolbar-btn toolbar-btn--sm toolbar-btn--icon${searchOpen ? " active" : ""}`}
        aria-pressed={searchOpen}
        aria-expanded={searchOpen}
        data-steering-search-toggle
        onClick={() => setSearchOpen((v) => !v)}
        title={searchOpen ? t("fileTree.hideSearch") : t("fileTree.showSearch")}
        aria-label={searchOpen ? t("fileTree.hideSearch") : t("fileTree.showSearch")}
      >
        <SearchIcon />
      </button>
      <button
        type="button"
        className="toolbar-btn toolbar-btn--sm toolbar-btn--icon"
        onClick={() => setRefreshNonce((n) => n + 1)}
        title={t("fileTree.refreshTitle")}
        aria-label={t("common.refresh")}
      >
        <RefreshIcon />
      </button>
      {plusMenuHasRows && (
        <button
          type="button"
          className="toolbar-btn toolbar-btn--sm toolbar-btn--icon"
          aria-haspopup="menu"
          aria-expanded={importMenu !== null}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setImportMenu(importMenu ? null : { x: r.left, y: r.bottom + 2 });
          }}
          title={t("projectFilesView.plusTitle")}
          aria-label={t("projectFilesView.plusTitle")}
        >
          <PlusIcon />
        </button>
      )}
      {importMenu && (
        <ContextMenuPortal
          x={importMenu.x}
          y={importMenu.y}
          onClose={() => setImportMenu(null)}
          keepBelow
        >
          {importDrop.canImport && (
            <>
              <button
                onClick={() => {
                  setImportMenu(null);
                  void importDrop.importViaDialog();
                }}
              >
                {t("projectFilesView.importFiles")}
              </button>
              <button
                onClick={() => {
                  setImportMenu(null);
                  void importDrop.importFolderViaDialog();
                }}
              >
                {t("projectFilesView.importFolder")}
              </button>
            </>
          )}
          {canOpenInOsBrowser && (
            <button
              onClick={() => {
                setImportMenu(null);
                openInOsBrowser();
              }}
            >
              {t("projectFilesView.openInFileManagerTitle")}
            </button>
          )}
          {!activeBox && projectDir && (
            <button
              role="menuitemcheckbox"
              aria-checked={showDownloads}
              className="project-menu-check"
              title={t("projectFilesView.showDownloadsTitle")}
              onClick={() => {
                setImportMenu(null);
                setShowDownloads(!showDownloads);
              }}
            >
              <span className="project-menu-check-slot">{showDownloads && <CheckIcon />}</span>
              {t("projectFilesView.showDownloads")}
            </button>
          )}
        </ContextMenuPortal>
      )}
    </>
  );
}
