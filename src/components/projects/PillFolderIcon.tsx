import type { ReactNode } from "react";
import type { GitDirtyState } from "../../stores/gitDirty";

/**
 * A project's folder with its git state as a dot in the corner
 * (`.pill-folder-icon.git-*` in top-bar.css): the folder itself stays neutral,
 * accent on the current project, so ordinary uncommitted work never paints the
 * pill red. Drawn by the project pill and by the "+N" menu's rows.
 */
export function PillFolderIcon({ git, children }: { git: GitDirtyState | undefined; children?: ReactNode }) {
  return (
    <span className={`pill-folder-icon git-${git ?? "clean"}`} aria-hidden>
      <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">
        <path d="M1.75 1A1.75 1.75 0 0 0 0 2.75v10.5C0 14.216.784 15 1.75 15h12.5A1.75 1.75 0 0 0 16 13.25v-8.5A1.75 1.75 0 0 0 14.25 3H7.5a.25.25 0 0 1-.2-.1l-.9-1.2C6.07 1.26 5.55 1 5 1H1.75Z" />
      </svg>
      {children}
    </span>
  );
}
