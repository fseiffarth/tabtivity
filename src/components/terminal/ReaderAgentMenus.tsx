import type { Dispatch, SetStateAction } from "react";
import { wrapStep } from "../../lib/wrapStep";
import { useT } from "../../lib/i18n";
import type { ReaderLive } from "../../lib/agents/readerLive";
import { UntestedTag } from "../common/UntestedTag";
import { splitByWork } from "../../../mobile-web/src/terminal/subagents";
import type { TranscriptEntry } from "../../../mobile-web/src/api";
import type { UntestedId } from "../../lib/untested";
import type { SubagentPick } from "./ReaderTurn";

/** The top bar's Subagents and Workspaces lists, over Diffs or Data. */
export function ReaderAgentMenus({ navigationSlot, available, sessionAgents, agentsEarlier, live, subagentLabel, subagentListOpen, setSubagentListOpen, subagentListId, workflowListOpen, setWorkflowListOpen, workflowListId, openAgent, showEarlier, onShowChat }: {
  navigationSlot: HTMLElement;
  /** The session's transcript has been read. */
  available: boolean;
  sessionAgents: readonly TranscriptEntry[];
  /** The subagents only earlier turns hold. */
  agentsEarlier: number;
  live: ReaderLive;
  subagentLabel: string;
  subagentListOpen: boolean;
  setSubagentListOpen: Dispatch<SetStateAction<boolean>>;
  subagentListId: string;
  workflowListOpen: boolean;
  setWorkflowListOpen: Dispatch<SetStateAction<boolean>>;
  workflowListId: string;
  openAgent: (turn: SubagentPick, fromList?: boolean) => void;
  showEarlier: () => void;
  onShowChat?: () => void;
}) {
  const t = useT();
  const moreEarlier = agentsEarlier > 0;
  /** A list of the session's `agent` entries under a toggle, the ones at work
   * grouped above the finished ones: in the top bar over Diffs or Data,
   * Subagents and Workspaces (Claude `Workflow` runs, the orchestrations) side
   * by side (over Chat the dock stands for them). A pick opens it in the chat
   * and brings the chat back. */
  const agentMenu = ({ list, earlier, label, region, untestedId, open, setOpen, listId }: {
    list: readonly TranscriptEntry[];
    /** Agents only earlier turns hold: counted, and read in by the last row. */
    earlier: number;
    label: string;
    region: string;
    untestedId: UntestedId;
    open: boolean;
    setOpen: (update: (open: boolean) => boolean) => void;
    listId: string;
  }) => (
    <nav className="terminal-reader-subagent-index" aria-label={region}>
      <button
        type="button"
        className="terminal-reader-subagent-toggle"
        aria-expanded={open}
        aria-controls={listId}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); setOpen(() => true); }
        }}
        onClick={() => {
          setOpen((was) => !was);
          // One list open at a time in the top bar.
          if (navigationSlot) (setOpen === setSubagentListOpen ? setWorkflowListOpen : setSubagentListOpen)(false);
        }}
      >
        <span>{label}</span>
        <UntestedTag id={untestedId} />
        <span className={open ? "terminal-reader-subagent-caret open" : "terminal-reader-subagent-caret"} aria-hidden="true">▾</span>
      </button>
      {open && (
        <div id={listId} className="terminal-reader-subagent-list" onKeyDown={(event) => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
          if (!buttons.length) return;
          const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : wrapStep(at, event.key === "ArrowDown" ? 1 : -1, buttons.length);
          buttons[next]?.focus();
        }}>
          {([["running", "mobile.subagent.running"], ["finished", "mobile.subagent.finished"]] as const).map(([group, heading]) => {
            const rows = splitByWork(list, !!live.working)[group];
            if (rows.length === 0) return null;
            const title = t(heading, { count: rows.length });
            return (
              <section key={group} className="terminal-reader-subagent-group" aria-label={title}>
                <h3 className="terminal-reader-subagent-head">{title}</h3>
                {rows.map((entry, index) => (
                  <button type="button" key={`${entry.at ?? ""}:${index}`} disabled={!entry.subagent} onClick={() => { openAgent(entry, true); if (navigationSlot) { setOpen(() => false); onShowChat?.(); } }}>
                    <small>
                      {entry.role ?? subagentLabel}
                      {group === "running" && (
                        <span className="terminal-reader-working-dots" role="img" aria-label={t("terminal.reader.working")}><i /><i /><i /></span>
                      )}
                    </small>
                    <span>{entry.text}{entry.cut && "…"}</span>
                  </button>
                ))}
              </section>
            );
          })}
          {earlier > 0 && (
            <button type="button" className="terminal-reader-subagent-earlier" onClick={showEarlier}>
              {t("mobile.subagent.earlier")}
            </button>
          )}
        </div>
      )}
    </nav>
  );
  /** In the top bar the orchestrations have their own Workspaces list. */
  const plainAgents = navigationSlot ? sessionAgents.filter((entry) => !entry.workflow) : sessionAgents;
  const workflowRuns = navigationSlot ? sessionAgents.filter((entry) => entry.workflow) : [];
  const subagentsMenu = available && (plainAgents.length > 0 || moreEarlier) ? agentMenu({
    list: plainAgents, earlier: agentsEarlier,
    label: t("mobile.subagent.index", { count: plainAgents.length + agentsEarlier }), region: t("mobile.subagent.indexRegion"),
    untestedId: "terminal.reader.subagents", open: subagentListOpen, setOpen: setSubagentListOpen, listId: subagentListId,
  }) : null;
  const workspacesMenu = available && workflowRuns.length > 0 ? agentMenu({
    list: workflowRuns, earlier: 0,
    label: t("terminal.reader.workspaces", { count: workflowRuns.length }), region: t("terminal.reader.workspacesRegion"),
    untestedId: "terminal.reader.topbar", open: workflowListOpen, setOpen: setWorkflowListOpen, listId: workflowListId,
  }) : null;
  return <>
    {subagentsMenu}
    {workspacesMenu}
  </>;
}
