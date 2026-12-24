import { useUiStyle } from "../../hooks/useUiStyle";
import { useT, type TranslationKey } from "../../lib/i18n";
import { closeTabWithConfirm } from "../../lib/remote/closeRemoteTab";
import { stackNames } from "../../lib/tabStacks";
import { reopenClosedAgentTab, type useClosedAgentTabs } from "../../stores/agents/closedAgentTabs";
import { archiveTabs, canArchiveTab } from "../../stores/tabArchive";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { canDuplicateTab } from "../../stores/tabs/tabKinds";
import { CliHandoffMenuItem } from "../agents/CliHandoffMenuItem";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { MenuShortcut } from "../common/MenuShortcut";
import { ArchiveIcon, ClockIcon, CloseIcon, PencilIcon, WindowIcon } from "../common/icons/Icon";
import { UntestedTag } from "../common/UntestedTag";
import { TabColorPicker } from "./TabColorPicker";
import { TabMarkMenuItems } from "./TabMarkMenuItems";

interface Props {
  menu: { x: number; y: number; key: string; index: number };
  scope: string;
  /** The strip's tabs, in order. */
  tabs: readonly TabEntry[];
  closedAgentTabs: ReturnType<typeof useClosedAgentTabs>;
  onClose: () => void;
  onRename: (key: string) => void;
  onNewStack: (key: string) => void;
  onDuplicate: (key: string) => void;
  onSchedule: (key: string) => void;
  onHandoff: (key: string) => void;
  onArchiveOthers: (key: string) => void;
  onCloseOthers: (key: string) => void;
  onCloseLeft: (index: number) => void;
  onCloseRight: (index: number) => void;
}

function Heading({ labelKey }: { labelKey: TranslationKey }) {
  const t = useT();
  return <div className="tab-new-menu-group-label">{t(labelKey)}</div>;
}

/**
 * A tab's right-click menu. Classic lists the rows in their historic order;
 * Lantern puts the same rows under three headings (this tab, organise, close),
 * in DOM order, so the arrow keys walk them as drawn.
 */
export function TabContextMenu({
  menu,
  scope,
  tabs,
  closedAgentTabs,
  onClose,
  onRename,
  onNewStack,
  onDuplicate,
  onSchedule,
  onHandoff,
  onArchiveOthers,
  onCloseOthers,
  onCloseLeft,
  onCloseRight,
}: Props) {
  const t = useT();
  const lantern = useUiStyle() === "lantern";
  const setTabColor = useTabsStore((s) => s.setTabColor);
  const setTabStack = useTabsStore((s) => s.setTabStack);
  const rename = (
    <>
      <button
        className="tab-new-menu-item"
        onClick={() => {
          onClose();
          onRename(menu.key);
        }}
      >
        <span className="tab-new-menu-dot tab-new-menu-dot--accent"><PencilIcon /></span>
        {t("common.rename")}
        {/* Carries the tab strip redesign's register row: no spot on the
            strip itself fits a pill. */}
        <UntestedTag id="tabBar.redesign" />
      </button>
    </>
  );
  const color = (
    <>
      {/* The picker keeps the menu OPEN after a pick: the tab recolours behind
          it, so trying a second hue is one more click rather than another
          right-click. Every other row here is a one-shot action and closes. */}
      <TabColorPicker
        current={tabs.find((tab) => tab.key === menu.key)?.color}
        onPick={(color) => setTabColor(menu.key, color)}
      />
    </>
  );
  const marks = (
    <>
      {/* Important / Urgent, and the to-do card link. */}
      {(() => {
        const menuTab = tabs.find((tb) => tb.key === menu.key);
        return menuTab ? (
          <TabMarkMenuItems tab={menuTab} scope={scope} onDone={() => onClose()} />
        ) : null;
      })()}
    </>
  );
  const groups = (
    <>
      {/* Tab groups: join one of this bar's groups, start a new one, or
          leave the one it is in. */}
      {(() => {
        const own = tabs.find((tb) => tb.key === menu.key)?.stack;
        return (
          <>
            {stackNames(tabs)
              .filter((name) => name !== own)
              .map((name) => (
                <button
                  key={`stack:${name}`}
                  className="tab-new-menu-item"
                  onClick={() => {
                    setTabStack(menu.key, name);
                    onClose();
                  }}
                >
                  <span className="tab-new-menu-dot tab-new-menu-dot--accent">▤</span>
                  {t("tabStack.addTo", { name })}
                </button>
              ))}
            <button
              className="tab-new-menu-item"
              onClick={() => onNewStack(menu.key)}
            >
              <span className="tab-new-menu-dot tab-new-menu-dot--accent">▤</span>
              {t("tabStack.newGroup")}
              <UntestedTag id="tabStack.newGroup" />
            </button>
            {own && (
              <button
                className="tab-new-menu-item"
                onClick={() => {
                  setTabStack(menu.key, undefined);
                  onClose();
                }}
              >
                <span className="tab-new-menu-dot tab-new-menu-dot--accent"><WindowIcon /></span>
                {t("tabStack.remove")}
              </button>
            )}
          </>
        );
      })()}
    </>
  );
  const duplicate = (
    <>
      {tabs.some((tab) => tab.key === menu.key && canDuplicateTab(tab)) && (
        <button
          className="tab-new-menu-item"
          onClick={() => onDuplicate(menu.key)}
        >
          <span className="tab-new-menu-dot tab-new-menu-dot--accent">⧉</span>
          {t("tabBar.duplicate")}
          <UntestedTag id="tabBar.1" />
        </button>
      )}
    </>
  );
  const schedule = (
    <>
      {tabs.some((tab) => tab.key === menu.key && (tab.kind === "agent" || tab.kind === "local_agent")) && (
        <button
          className="tab-new-menu-item"
          onClick={() => {
            onSchedule(menu.key);
            onClose();
          }}
        >
          <span className="tab-new-menu-dot tab-new-menu-dot--accent"><ClockIcon /></span>
          {t("agentSchedule.menu")}
          <UntestedTag id="tabBar.2" />
        </button>
      )}
    </>
  );
  const handoff = (
    <>
      {(() => {
        const menuTab = tabs.find((tb) => tb.key === menu.key);
        return menuTab ? (
          <CliHandoffMenuItem
            scope={scope}
            tab={menuTab}
            onOpen={() => {
              onHandoff(menuTab.key);
              onClose();
            }}
          />
        ) : null;
      })()}
    </>
  );
  const closing = (
    <>
      {tabs.some((tab) => tab.key === menu.key && canArchiveTab(scope, tab)) && (
        <button
          className="tab-new-menu-item"
          title={t("tabArchive.archiveTitle")}
          onClick={() => {
            void archiveTabs(scope, [menu.key]);
            onClose();
          }}
        >
          <span className="tab-new-menu-dot tab-new-menu-dot--accent"><ArchiveIcon /></span>
          {t("tabArchive.archive")}
          <UntestedTag id="tabArchive.archive" />
        </button>
      )}
      {tabs.some((tab) => tab.key !== menu.key && canArchiveTab(scope, tab)) && (
        <button
          className="tab-new-menu-item"
          title={t("tabArchive.archiveOthersTitle")}
          onClick={() => {
            onArchiveOthers(menu.key);
            onClose();
          }}
        >
          <span className="tab-new-menu-dot tab-new-menu-dot--accent"><ArchiveIcon /></span>
          {t("tabArchive.archiveOthers")}
        </button>
      )}
      <button
        className="tab-new-menu-item"
        onClick={() => {
          void closeTabWithConfirm(menu.key);
          onClose();
        }}
      >
        <span className="tab-new-menu-dot tab-new-menu-dot--danger"><CloseIcon /></span>
        {t("common.close")}
        <MenuShortcut chord="closeTab" />
      </button>
      <button
        className="tab-new-menu-item"
        disabled={tabs.length <= 1}
        onClick={() => {
          onCloseOthers(menu.key);
          onClose();
        }}
      >
        <span className="tab-new-menu-dot tab-new-menu-dot--danger"><CloseIcon /></span>
        {t("tabBar.closeOthers")}
      </button>
      <button
        className="tab-new-menu-item"
        disabled={menu.index === 0}
        onClick={() => {
          onCloseLeft(menu.index);
          onClose();
        }}
      >
        <span className="tab-new-menu-dot tab-new-menu-dot--danger"><CloseIcon /></span>
        {t("tabBar.closeToLeft")}
      </button>
      <button
        className="tab-new-menu-item"
        disabled={menu.index === tabs.length - 1}
        onClick={() => {
          onCloseRight(menu.index);
          onClose();
        }}
      >
        <span className="tab-new-menu-dot tab-new-menu-dot--danger"><CloseIcon /></span>
        {t("tabBar.closeToRight")}
      </button>
      {closedAgentTabs.length > 0 && (
        <button
          className="tab-new-menu-item"
          title={t("tabBar.reopenClosedTitle", { label: closedAgentTabs[0].tab.label })}
          onClick={() => {
            reopenClosedAgentTab(scope);
            onClose();
          }}
        >
          <span className="tab-new-menu-dot tab-new-menu-dot--accent">↺</span>
          {t("tabBar.reopenClosed")}
          <UntestedTag id="tabBar.reopenClosed" />
          <MenuShortcut chord="reopenClosedTab" />
        </button>
      )}
    </>
  );
  return (
    <ContextMenuPortal x={menu.x} y={menu.y} onClose={onClose} className="tab-new-menu">
      {lantern ? (
        <>
          <Heading labelKey="tabMenu.group.tab" />
          {rename}
          {duplicate}
          {schedule}
          {handoff}
          <Heading labelKey="tabMenu.group.organise" />
          {groups}
          {marks}
          {color}
          <Heading labelKey="tabMenu.group.close" />
          {closing}
          <UntestedTag id="lantern.inbox.menus" />
        </>
      ) : (
        <>
          {rename}
          {color}
          {marks}
          {groups}
          {duplicate}
          {schedule}
          {handoff}
          {closing}
        </>
      )}
    </ContextMenuPortal>
  );
}
