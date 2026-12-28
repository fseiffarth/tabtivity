// The phone chat's header, right of the back button and the lamp: what it is a
// chat of, a tablet's pills, the pane or drawer button, and the view pill.
import { FileImageIcon } from "../../../../src/components/common/icons/Icon";
import { FolderIcon, ListIcon, MeterIcon, MoreIcon } from "../../glyphs";
import { useT, type TranslationKey } from "../../../../src/lib/i18n";
import { TabbyHead } from "../../components/TabbyHead";
import { type Dispatch, type SetStateAction } from "react";
import { type OutboxFile, type TabRow } from "../../api";
import { type TerminalViewChoice } from "../../prefs";
import { isUntested } from "../../../../src/lib/untested";
import { useAssistantSheet } from "./useAssistantSheet";
import { useModelChip, useModelSheet } from "./useModelSheet";
import { usePaneLayout, useProjectPane } from "./useProjectPane";

/** The tab's name over its project's (a way to the wheel), or Tabby's head. */
export function HeaderTitle({
  tab, projectOfTab, bare, openTab, switchProject, connected, agentOccupied, assistant, modelChip, pane, view,
}: {
  tab: TabRow;
  projectOfTab: string | undefined;
  bare: boolean;
  openTab?: (tab: TabRow) => void;
  switchProject?: () => void;
  connected: boolean;
  agentOccupied: boolean;
  assistant: ReturnType<typeof useAssistantSheet>;
  modelChip: string;
  pane: ReturnType<typeof useProjectPane>;
  view: TerminalViewChoice;
}) {
  const t = useT();
  const { assistantModels, openAssistantSheet, assistantSheet } = assistant;
  const { headProject, projectName, tabLabel, tablet, phoneLandscape } = pane;
  const worktreeCaption = tab.kind !== "agent" && tab.worktree ? [t("terminal.reader.worktree", { name: tab.worktree.label })] : [];
  return <>
      {bare && projectOfTab
        // Tabby's one chat: its CLI is the title, a dropdown, with Relaunch.
        ? <TabbyHead tab={tab} scope={projectOfTab} openTab={openTab} model={{
          label: assistantModels?.models.find((model) => model.id === assistantModels.current)?.label ?? modelChip,
          open: openAssistantSheet,
          disabled: !connected || agentOccupied,
          expanded: assistantSheet,
        }} />
        : switchProject && headProject
        ? <div className="terminal-title can-switch"><h1>{tabLabel}</h1><small className="project-switch-line">
          <button type="button" className="project-switch" onClick={switchProject} aria-haspopup="dialog" aria-label={t("mobile.wheel.openFrom", { project: headProject })} title={t("mobile.wheel.title")}><span>{headProject}</span><span className="view-caret" aria-hidden="true" /></button>
          {worktreeCaption.length > 0 && <span className="project-switch-rest">{["", ...worktreeCaption].join(" · ")}</span>}
        </small></div>
        : <div className="terminal-title"><h1>{tabLabel}</h1><small>{tablet && projectName ? [projectName, ...worktreeCaption].join(" · ") : [t(tab.kind === "agent" ? "mobile.focus.agentSession" : "mobile.focus.shellSession"), ...worktreeCaption].join(" · ")}</small></div>}
      {/* A tablet has the width to keep the model and the queue in the header
          (a phone has them in the facts row and under the queued bubbles). */}
      {tablet && isUntested("mobile.tablet") && <span className="untested">{t("mobile.newTab.untested")}</span>}
      {!tablet && phoneLandscape && view === "focus" && tab.kind === "agent" && isUntested("mobile.phoneLandscape") && <span className="untested">{t("mobile.newTab.untested")}</span>}
  </>;
}

/** The model and queue pills, the pane's button and the gallery's. */
export function HeaderPills({
  project, connected, models, chip, modelPill, queuePill, queueSheet, setQueueSheet, queuedCount, pane,
  layout, paneCount, tabOutbox, setGallery,
}: {
  project: string | undefined;
  connected: boolean;
  models: ReturnType<typeof useModelSheet>;
  chip: ReturnType<typeof useModelChip>;
  modelPill: boolean;
  queuePill: boolean;
  queueSheet: boolean;
  setQueueSheet: Dispatch<SetStateAction<boolean>>;
  queuedCount: number;
  pane: ReturnType<typeof useProjectPane>;
  layout: ReturnType<typeof usePaneLayout>;
  /** The subagents at work the closed pane's button counts. */
  paneCount: number;
  tabOutbox: OutboxFile[];
  setGallery: Dispatch<SetStateAction<boolean>>;
}) {
  const t = useT();
  const { selectModel, modelSheet } = models;
  const { chipModel, chipEffort } = chip;
  const { splitTier, tablet, togglePane, paneOpen, filesLabel, filesOpen, setFilesOpen } = pane;
  const { overviewOffered, paneButton } = layout;
  return <>
      {modelPill && <button type="button" className="header-pill header-model" disabled={!connected} data-phone-hint="model" onClick={selectModel} aria-haspopup="dialog" aria-expanded={modelSheet} title={t("mobile.facts.modelHint")} aria-label={chipEffort ? `${chipModel} · ${t("terminal.reader.effort", { effort: chipEffort })}` : chipModel}><span className="fact-action-label">{chipModel}</span>{chipEffort && <span className="fact-effort" aria-hidden="true"><MeterIcon size="1em" />{chipEffort}</span>}<span className="view-caret" aria-hidden="true" /></button>}
      {queuePill && <button type="button" className="header-pill header-queue" onClick={() => setQueueSheet(true)} aria-haspopup="dialog" aria-expanded={queueSheet} title={t("mobile.queue.title")} aria-label={queuedCount > 0 ? t("mobile.queue.count", { count: queuedCount }) : t("mobile.queue.title")}><ListIcon size="1em" />{queuedCount > 0 && <span className="header-count" aria-hidden="true">{queuedCount}</span>}</button>}
      {/* The project's drawer, the ☰ the project screen carries too: what a
          right→left swipe over the output pulls in, offered while the
          desktop's "Project files on the phone" switch is on. In landscape
          it opens and closes the pane beside the chat instead: an agent's
          overview (counting the subagents at work while it is closed), any
          other tab's library. */}
      {splitTier ? paneButton && <button
        className={paneCount > 0 ? "drawer-open has-count" : "drawer-open"}
        data-phone-hint="menu"
        onClick={togglePane}
        aria-pressed={paneOpen}
        aria-label={overviewOffered
          ? paneCount > 0 ? t("mobile.chatOverview.toggleRunning", { count: paneCount }) : t("mobile.chatOverview.toggle")
          : t("mobile.files.toggle")}
        title={t(overviewOffered ? "mobile.chatOverview.toggle" : "mobile.files.toggle")}
      ><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><path d="M14.5 4.5v15" /></svg>{paneCount > 0 && <span className="header-count" aria-hidden="true">{paneCount}</span>}</button>
        : project && filesLabel !== null && <button
        className="drawer-open"
        data-phone-hint="menu"
        onClick={() => setFilesOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={filesOpen}
        aria-label={t("mobile.project.menu")}
        title={t("mobile.project.menu")}
      >{tablet ? <FolderIcon size="1em" /> : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>}</button>}
      {tabOutbox.length > 0 && !overviewOffered && <button className="terminal-gallery" onClick={() => setGallery(true)} aria-label={t("mobile.outbox.galleryOpen", { count: tabOutbox.length })} title={t("mobile.outbox.region")}><span aria-hidden="true"><FileImageIcon /></span><small>{tabOutbox.length}</small></button>}
  </>;
}

/** Folds the list beside a landscape chat away and brings it back: the left
 * twin of the pane button above, and the project header's own list button. */
export function ListToggle({ splitList }: { splitList?: { hidden: boolean; toggle: () => void } }) {
  const t = useT();
  if (!splitList) return null;
  const word = t(splitList.hidden ? "mobile.split.showList" : "mobile.split.hideList");
  return <>
    <button type="button" className="drawer-open list-toggle" onClick={splitList.toggle} aria-pressed={!splitList.hidden} aria-label={word} title={word}><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><path d="M9.5 4.5v15" /></svg></button>
    {isUntested("mobile.split.chatHideList") && <span className="untested list-toggle-untested">{t("mobile.newTab.untested")}</span>}
  </>;
}

/** The view pill, and the two views side by side on a tablet and under
 * Lantern. */
export function ViewSwitch({
  tab, tablet, lantern, view, chatUnavailable, diffsShown, focusLabel, focusMenu, setFocusMenu, pickView,
}: {
  tab: TabRow;
  tablet: boolean;
  lantern: boolean;
  view: TerminalViewChoice;
  chatUnavailable: boolean;
  diffsShown: boolean;
  focusLabel: TranslationKey;
  focusMenu: boolean;
  setFocusMenu: Dispatch<SetStateAction<boolean>>;
  pickView: (choice: "focus" | "diffs" | "terminal") => void;
}) {
  const t = useT();
  const segmented = tablet || lantern;
  return <>
      {/* One pill named after the view on screen; its list switches views and,
          on an agent tab's Chat, says where the chat reads from. */}
      <div className="terminal-view-switch" role={segmented ? "group" : undefined} aria-label={segmented ? t("mobile.focus.outputView") : undefined}>
        {/* A tablet (and Lantern) shows the two views side by side; the pill
            after them keeps the list's other rows (Diffs, read aloud,
            hands-free, languages). */}
        {segmented && <>
          {!tab.no_chat && <button type="button" className="view-seg" aria-pressed={view === "focus" && !diffsShown} aria-disabled={chatUnavailable ? "true" : undefined} onClick={() => pickView("focus")}>{t(focusLabel)}</button>}
          <button type="button" className="view-seg" aria-pressed={view === "terminal" && !diffsShown} onClick={() => pickView("terminal")}>{t("mobile.focus.terminal")}</button>
        </>}
        <button
        className="view-pill"
        aria-haspopup="menu"
        aria-expanded={focusMenu}
        title={t("mobile.focus.outputView")}
        aria-label={segmented && !diffsShown ? t("mobile.focus.outputView") : undefined}
        onClick={() => setFocusMenu((open) => !open)}
      >{!segmented || diffsShown ? t(diffsShown ? "terminal.reader.changes" : view === "terminal" ? "mobile.focus.terminal" : focusLabel) : null}{lantern && !tablet && !diffsShown ? <MoreIcon size="1em" /> : <span className="view-caret" aria-hidden="true" />}</button></div>
  </>;
}
