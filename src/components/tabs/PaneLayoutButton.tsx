import { useRef, useState } from "react";
import { useT } from "../../lib/i18n";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { SidebarIcon, SquareIcon, TerminalIcon, WindowIcon } from "../common/icons/Icon";
import { UntestedTag } from "../common/UntestedTag";
import { useClassicWorkspace } from "../layout/classicWorkspace";

interface Props {
  groupId: string;
  target?: string;
  onSplit: () => void;
}

/** One compact control even when several narrow panes share the window. */
export function PaneLayoutButton({ groupId, target, onSplit }: Props) {
  const workspace = useClassicWorkspace();
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  if (!workspace) return null;
  const focused = workspace.groupId === groupId;
  const title = t(focused ? "paneLayout.restore" : "paneLayout.menu");

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`pane-layout-button${focused ? " active" : ""}`}
        title={title}
        aria-label={title}
        aria-haspopup={focused ? undefined : "menu"}
        aria-expanded={focused ? undefined : !!menu}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          if (focused) {
            workspace.focus(null);
            return;
          }
          const rect = e.currentTarget.getBoundingClientRect();
          setMenu({ x: rect.left, y: rect.bottom });
        }}
      >
        {focused ? <WindowIcon /> : <SidebarIcon />}
      </button>
      {menu && (
        <ContextMenuPortal
          x={menu.x}
          y={menu.y}
          className="tab-new-menu"
          onClose={() => {
            setMenu(null);
            trigger.current?.focus({ preventScroll: true });
          }}
        >
          <button
            type="button"
            autoFocus
            className="tab-new-menu-item"
            onClick={() => {
              setMenu(null);
              workspace.focus(groupId);
            }}
          >
            <SquareIcon />
            {t("paneLayout.focus")}
            <UntestedTag id="paneLayout.focus" />
          </button>
          <button
            type="button"
            className="tab-new-menu-item"
            onClick={() => {
              setMenu(null);
              onSplit();
            }}
          >
            <TerminalIcon />
            {t("paneLayout.split")}
            {target && <span>{target}</span>}
            <UntestedTag id="paneLayout.split" />
          </button>
        </ContextMenuPortal>
      )}
    </>
  );
}
