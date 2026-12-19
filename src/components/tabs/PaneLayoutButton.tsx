import { useT } from "../../lib/i18n";
import { allGroups, useTabsStore } from "../../stores/tabs";
import { FocusIcon, RestoreIcon } from "../common/icons/Icon";
import { UntestedTag } from "../common/UntestedTag";
import { usePaneWorkspace } from "../layout/paneWorkspace";

interface Props {
  groupId: string;
}

/**
 * The tab bar's pane focus control. At rest it is one plain Focus button: a
 * click lets this pane take the whole workspace. While the pane is focused it
 * becomes a labelled chip — "Restore · Esc" — with how many panes are hidden
 * beside it, so the state and the way back are both on screen. The focused
 * pane also wears an accent frame (`.center-panel[data-pane-focus]`).
 */
export function PaneLayoutButton({ groupId }: Props) {
  const workspace = usePaneWorkspace();
  const t = useT();
  const hidden = useTabsStore((s) => Math.max(0, allGroups(s.layout).length - 1));
  if (!workspace) return null;
  const focused = workspace.groupId === groupId;

  if (focused) {
    const title = t("paneLayout.restore");
    return (
      <>
        {hidden > 0 && <span className="pane-focus-hidden">{t("paneLayout.hidden", { count: hidden })}</span>}
        <button
          type="button"
          className="pane-restore-chip"
          title={title}
          aria-label={title}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            workspace.focus(null);
          }}
        >
          <RestoreIcon />
          {t("paneLayout.restoreLabel")}
          <kbd>{t("paneLayout.escKey")}</kbd>
          <UntestedTag id="paneLayout.focus" />
        </button>
      </>
    );
  }

  const title = t("paneLayout.focus");
  return (
    <button
      type="button"
      className="pane-layout-button"
      title={title}
      aria-label={title}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        workspace.focus(groupId);
      }}
    >
      <FocusIcon />
    </button>
  );
}
