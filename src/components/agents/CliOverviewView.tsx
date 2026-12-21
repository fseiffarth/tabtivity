import { useCallback, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { overviewMeters, planLabel, type CliOverviewRow } from "../../../shared/cliOverview";
import { resetText } from "../../../mobile-web/src/terminal/limitResets";
import { AGENT_CLI_ROWS } from "../../lib/agents/agentClis";
import { useI18nStore, useT, dateLocale } from "../../lib/i18n";
import { usePoll, type PollRun } from "../../lib/usePoll";
import { useTabsStore } from "../../stores/tabs";
import { UntestedTag } from "../common/UntestedTag";
import { SidePanelViewTitle } from "../files/SidePanelViewTitle";
import { RefreshIcon, TerminalIcon } from "../common/icons/Icon";

/** The phone's pacing for a usage panel: often enough to watch a window fill,
 *  rare enough that the CLI is not spawned for nothing (its read is cached
 *  60 s on the backend anyway). */
const POLL_MS = 5 * 60_000;

/** Open tabs per CLI id, over every scope the window holds. */
function useOpenTabs(): Record<string, number> {
  const tabsByScope = useTabsStore((state) => state.tabsByScope);
  return useMemo(() => {
    const idOfBin = new Map(AGENT_CLI_ROWS.map((row) => [row.bin, row.id]));
    const counts: Record<string, number> = {};
    for (const tabs of Object.values(tabsByScope)) {
      for (const tab of tabs ?? []) {
        const id = tab.cmd ? idOfBin.get(tab.cmd) : undefined;
        if (id) counts[id] = (counts[id] ?? 0) + 1;
      }
    }
    return counts;
  }, [tabsByScope]);
}

/** The side panel's CLIs view: `CliOverviewBody` filling the panel, its
 *  toolbar fixed and its list scrolling. */
export function CliOverviewView({ active }: { active: boolean }) {
  return <div className="cli-overview-view">
    <CliOverviewBody active={active} panelTitle />
  </div>;
}

/**
 * The CLIs overview's body — one component for its two hosts, the side
 * panel's CLIs view and the Agents view's Usage section: per agent CLI in use, its plan, the account it
 * is signed in as, its usage windows with when each rolls over, and how many
 * of its tabs are open (`docs/done/cli_overview_plan.md`). Account-wide, so the
 * same in every scope. Read while shown, every few minutes; Refresh asks again.
 */
export function CliOverviewBody({ active, panelTitle = false }: {
  active: boolean;
  /** The side panel's view: its title row starts with the view's own title
   *  (`SidePanelViewTitle`), not this section's heading. */
  panelTitle?: boolean;
}) {
  const t = useT();
  const lang = useI18nStore((state) => state.lang);
  const openTabs = useOpenTabs();
  const [rows, setRows] = useState<CliOverviewRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [readAt, setReadAt] = useState(() => Date.now());

  const load = useCallback(async (refresh: boolean, stopped?: () => boolean) => {
    setBusy(true);
    try {
      const next = await invoke<CliOverviewRow[]>("agent_overview", { refresh });
      if (stopped?.()) return;
      setRows(next);
      setFailed(false);
      setReadAt(Date.now());
    } catch {
      if (!stopped?.()) setFailed(true);
    } finally {
      if (!stopped?.()) setBusy(false);
    }
  }, []);

  // Stable, or `usePoll` restarts on every render, and its immediate run's
  // answer re-renders: the panel then read the CLIs back to back while shown.
  const poll = useCallback((run: PollRun) => load(false, () => run.stopped), [load]);
  usePoll(poll, POLL_MS, { enabled: active });

  // Rows with an open tab but no login, plan or reading still say they are
  // in use: the backend lists only what the store knows about.
  const shown = useMemo(() => {
    const list = [...(rows ?? [])];
    for (const cli of AGENT_CLI_ROWS) {
      if (openTabs[cli.id] && !list.some((row) => row.id === cli.id)) {
        list.push({ id: cli.id, label: cli.label, signedIn: false });
      }
    }
    return list;
  }, [rows, openTabs]);

  // The panel's words are placed against the moment they were read; the
  // countdown against now.
  const readTime = new Date(readAt);
  const clock = new Date();
  const dateFormat = new Intl.DateTimeFormat(dateLocale(lang), { month: "short", day: "numeric" });
  const timeFormat = new Intl.DateTimeFormat(dateLocale(lang), { hour: "numeric", minute: "2-digit" });

  return <section className="cli-overview">
      <div className="sp-toolbar">
        {panelTitle
          ? <SidePanelViewTitle view="clis" />
          : <span className="sp-toolbar-title">{t("cliOverview.title")}</span>}
        <span className="cli-overview-scope" title={t("cliOverview.allProjectsTitle")}>{t("cliOverview.allProjects")}</span>
        <span className="sp-toolbar-meta" data-testid="cli-read-time">{t("cliOverview.readAt", { time: timeFormat.format(readTime) })}</span>
        <UntestedTag id="clis.overview" />
        <div className="sp-toolbar-end">
          <button
            type="button"
            className="toolbar-btn toolbar-btn--sm"
            disabled={busy}
            onClick={() => void load(true)}
            title={t("common.refresh")}
            aria-label={t("common.refresh")}
          ><RefreshIcon /></button>
        </div>
      </div>
      <div className="cli-overview-list">
        {failed && <p className="sp-note">{t("cliOverview.failed")}</p>}
        {rows && shown.length === 0 && <p className="sp-note">{t("cliOverview.empty")}</p>}
        {!rows && !failed && <p className="sp-note">{t("pdfMeta.reading")}</p>}
        {shown.map((row) => {
          const meters = overviewMeters(row, clock);
          const tabs = openTabs[row.id] ?? 0;
          const facts = [
            row.account,
            row.signedIn ? null : t("cliOverview.notSignedIn"),
            row.plan?.until ? t("cliOverview.planUntil", { date: dateFormat.format(new Date(row.plan.until)) }) : null,
          ].filter(Boolean);
          return <article className="cli-overview-card" key={row.id} aria-label={row.label}>
            <div className="sp-row sp-row--plain sp-row--two">
              <span className="sp-row-main">
                <TerminalIcon className="cli-overview-icon" />
                <span className="sp-row-text">
                  <span className="cli-overview-head">
                    <span className="sp-row-name">{row.label}</span>
                    {row.plan && <span className="cli-overview-plan">{planLabel(row.plan)}</span>}
                    {row.id === "antigravity" && meters.length > 0 && <UntestedTag id="clis.antigravityQuota" />}
                  </span>
                  {facts.length > 0 && <span className="sp-row-sub">{facts.join(" · ")}</span>}
                </span>
              </span>
              <span className="sp-row-meta">{tabs ? t(tabs === 1 ? "cliOverview.tabsOne" : "cliOverview.tabs", { count: tabs }) : null}</span>
            </div>
            {meters.length > 0 && <div className="cli-overview-meters">
              {meters.map((meter) => <div className="cli-overview-meter" key={meter.label}>
                <span className="cli-overview-meter-label">{meter.label}</span>
                <span
                  className="sp-bar"
                  role="img"
                  aria-label={t("mobile.status.meterUsed", { label: meter.label, percent: Math.round(meter.percent) })}
                ><span style={{ width: `${meter.percent}%` }} /></span>
                <span className="cli-overview-meter-pct">{t("cliOverview.used", { percent: Math.round(meter.percent) })}</span>
                {meter.resets && <small>{resetText(meter.resets, clock, readTime)}</small>}
              </div>)}
            </div>}
            {row.limits && meters.length > 0 && <p className="cli-overview-facts">
              {t("cliOverview.asOf", { time: timeFormat.format(new Date(row.limits.readAt * 1000)) })}
            </p>}
            {row.signedIn && meters.length === 0 && <p className="cli-overview-facts">
              {row.usage?.code ? t("cliOverview.usageFailed") : t("cliOverview.noUsage")}
            </p>}
          </article>;
        })}
      </div>
    </section>;
}
