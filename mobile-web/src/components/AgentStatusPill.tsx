import type { ReactNode } from "react";
import type { AgentStatus } from "../api";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { CheckIcon, PlayMark, QuestionIcon, StopIcon } from "../glyphs";

/** The desktop tab strip's status glyphs (`TabStatusMark`): ▶ working,
 *  ? waiting on a decision, ■ interrupted, ✓ finished — all drawn from the
 *  desktop's icon set. Phones hand ▶ ■ ✓ to the colour-emoji font even with
 *  U+FE0E, where they ignore the pill's colour; a drawn icon follows it. */
export const AGENT_STATUS_GLYPH: Record<AgentStatus, ReactNode> = {
  working: <PlayMark />,
  question: <QuestionIcon size="1em" />,
  interrupted: <StopIcon size="1em" />,
  done: <CheckIcon size="1em" />,
};

/** The state's word, in the phone's language. */
export const AGENT_STATUS_WORD: Record<AgentStatus, TranslationKey> = {
  working: "mobile.agentStatus.working",
  question: "mobile.agentStatus.question",
  interrupted: "mobile.agentStatus.interrupted",
  done: "mobile.agentStatus.done",
};

/** A tab's agent state, as the project and Activity lists both show it: the
 *  desktop's glyph, then the word. The glyph is decoration on a pill that
 *  already names its state, so a screen reader hears the word alone. */
export function AgentStatusPill({ status }: { status: AgentStatus }) {
  const t = useT();
  return <small className={`agent-status ${status}`}><span className="agent-status-glyph" aria-hidden="true">{AGENT_STATUS_GLYPH[status]}</span>{t(AGENT_STATUS_WORD[status])}</small>;
}

/** The same state as the bare glyph, for the project screen's tab cards, which
 *  wear it as a badge on their tile's corner, and Home's Needs you rows. It has
 *  no word beside it, so the word is its accessible name. The glyph sits in its
 *  own span because the badge's own `transform` pulses — the glyph's motion
 *  needs its own. */
export function AgentStatusMark({ status, label }: { status: AgentStatus; label?: string }) {
  const t = useT();
  const word = label ?? t(AGENT_STATUS_WORD[status]);
  return <span className={`agent-status tab-card-status ${status}`} role="img" aria-label={word} title={word}><span className="agent-status-glyph" aria-hidden="true">{AGENT_STATUS_GLYPH[status]}</span></span>;
}
