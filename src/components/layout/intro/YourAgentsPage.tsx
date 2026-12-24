import { useEffect, useRef, useState } from "react";
import { useT, type TranslationKey } from "../../../lib/i18n";
import { AGENT_CLI_ROWS, agentBinForId, type AgentCliRow } from "../../../lib/agents/agentClis";
import { loginIdForCmd } from "../../../lib/agents/signInLaunch";
import { useSettingsStore } from "../../../stores/settings";
import { ErrorNote } from "../../common/ErrorNote";
import { UntestedTag } from "../../common/UntestedTag";
import { CheckIcon } from "../../common/icons/Icon";
import { applyAgentPicks, readAgentPickMarks, writeAgentPickMarks } from "./agentPicks";

/** The best-known CLIs, by registry id: what brings each one along. */
const BLURB_KEYS: Readonly<Record<string, TranslationKey>> = {
  claude: "intro.yourAgents.blurb.claude",
  codex: "intro.yourAgents.blurb.codex",
  antigravity: "intro.yourAgents.blurb.antigravity",
  gemini: "intro.yourAgents.blurb.gemini",
  vibe: "intro.yourAgents.blurb.vibe",
  opencode: "intro.yourAgents.blurb.opencode",
  "cursor-agent": "intro.yourAgents.blurb.cursor",
  copilot: "intro.yourAgents.blurb.copilot",
};

const KNOWN_ROWS = AGENT_CLI_ROWS.filter((row) => row.id in BLURB_KEYS);
const MORE_ROWS = AGENT_CLI_ROWS.filter((row) => !(row.id in BLURB_KEYS));

/**
 * "Which agents do you own?": the best-known CLIs as toggle cards, the rest of
 * the registry folded behind More agents. A tick is saved at once: it makes the
 * CLI a quick pick of the + menu, and the first one the default agent
 * (`agentPicks`). CLIs this computer holds a login for are marked and, until
 * the question has any answer, ticked once.
 */
export function YourAgentsPage({ owned, onOwned, detected }: {
  owned: readonly string[];
  onOwned: (ids: string[]) => void;
  detected: readonly string[];
}) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const defaultAgent = useSettingsStore((s) => s.settings?.default_agent_cmd);
  const isFound = (row: AgentCliRow) => detected.includes(loginIdForCmd(row.bin));
  const [moreOpen, setMoreOpen] = useState(() => MORE_ROWS.some((row) => owned.includes(row.id) || isFound(row)));

  // Also held here, so an answer counts where the browser storage is blocked.
  const asked = useRef(false);
  const answer = (ids: string[]) => {
    asked.current = true;
    writeAgentPickMarks({ ...readAgentPickMarks(), asked: true });
    setError(null);
    onOwned(ids);
    applyAgentPicks(owned, ids).catch((e) => setError(String(e)));
  };
  const toggle = (id: string) =>
    answer(owned.includes(id) ? owned.filter((other) => other !== id) : [...owned, id]);

  const tickFound = () => {
    if (detected.length === 0 || owned.length > 0 || asked.current || readAgentPickMarks().asked) return;
    const found = AGENT_CLI_ROWS.filter(isFound);
    if (found.length === 0) return;
    if (found.some((row) => !(row.id in BLURB_KEYS))) setMoreOpen(true);
    answer(found.map((row) => row.id));
  };
  // No dependency list: the import offer may arrive after the mount, and
  // `asked` ends this for good.
  useEffect(tickFound);

  const starts = AGENT_CLI_ROWS.find((row) => row.bin === agentBinForId(defaultAgent ?? ""));

  return (
    <>
      <p className="settings-help">
        {t("intro.yourAgents.lead")} <UntestedTag id="desktop.intro.yourAgents" />
      </p>
      <div className="intro-goal-grid" role="group" aria-label={t("intro.yourAgents.groupLabel")}>
        {KNOWN_ROWS.map((row) => {
          const on = owned.includes(row.id);
          return (
            <button
              key={row.id}
              type="button"
              className="settings-card intro-goal-card"
              aria-pressed={on}
              onClick={() => toggle(row.id)}
            >
              <span className="intro-goal-text">
                <span className="how-to-start-step-title">{row.label}</span>
                <span className="settings-help">{t(BLURB_KEYS[row.id])}</span>
                {isFound(row) && <span className="settings-help">{t("intro.yourAgents.found")}</span>}
              </span>
              <span className="intro-goal-check" aria-hidden="true">
                {on ? <CheckIcon /> : ""}
              </span>
            </button>
          );
        })}
      </div>
      <details className="intro-more" open={moreOpen} onToggle={(e) => setMoreOpen(e.currentTarget.open)}>
        <summary>{t("intro.yourAgents.more")}</summary>
        <div className="intro-choice-row" role="group" aria-label={t("intro.yourAgents.more")}>
          {MORE_ROWS.map((row) => {
            const on = owned.includes(row.id);
            return (
              <button
                key={row.id}
                type="button"
                className="settings-btn sm"
                aria-pressed={on}
                onClick={() => toggle(row.id)}
              >
                {row.label}
                {isFound(row) && ` (${t("intro.yourAgents.found")})`}
                {on && <CheckIcon size={12} />}
              </button>
            );
          })}
        </div>
      </details>
      <p className="settings-help intro-goal-preview" aria-live="polite">
        {owned.length === 0
          ? t("intro.yourAgents.none")
          : starts && t("intro.yourAgents.default", { label: starts.label })}
      </p>
      {error && <ErrorNote className="project-dialog-error" error={error} />}
    </>
  );
}
