/**
 * "Fix CI while I'm away" (`git_autopilot_*`, `docs/git_lane_pr_plan.md` §11):
 * the lengths it can be turned on for, and the one setter.
 */
import { invoke } from "@tauri-apps/api/core";
import type { TranslationKey } from "./i18n";
import type { GitCiAutopilot } from "../types";
import type { UntestedId } from "./untested";
import { formatTimeOfDay, parseTimeOfDay } from "./agents/agentCron";
import { readUse24h } from "./timeFormat";

/** The git lane's change event (`services::git_push_mcp::CHANGED_EVENT`). */
export const GIT_PUSH_MCP_CHANGED = "git-push-mcp-changed";

/** The part of `useDialogs().chooseOption` the question below uses. */
type Choose = (spec: {
  title: string;
  body?: string;
  untested?: UntestedId;
  options: { id: string; label: string }[];
}) => Promise<string | null>;

/** The part of `useDialogs().promptText` the custom time uses. */
type Prompt = (spec: {
  title: string;
  body?: string;
  label: string;
  initial?: string;
  confirmLabel?: string;
  time?: boolean;
}) => Promise<string | null>;

const HOUR = 3_600_000;
/** The backend refuses more than 24 h ahead; a minute inside it. */
const LONGEST = 24 * HOUR - 60_000;

/** The next time after `now` the local clock shows `minutes` past midnight,
 *  kept inside the backend's 24 h (the day the clocks go back, it can be 25 h
 *  away). */
export function nextClockTime(now: Date, minutes: number): Date {
  const at = new Date(now);
  at.setHours(0, minutes, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at.getTime() - now.getTime() > LONGEST ? new Date(now.getTime() + LONGEST) : at;
}

export function nextEightAm(now: Date): Date {
  return nextClockTime(now, 8 * 60);
}

export function twelveHoursFrom(now: Date): Date {
  return new Date(now.getTime() + 12 * HOUR);
}

/** The expiry as the chip shows it: weekday and time, on the app's clock. */
export function formatAutopilotUntil(until: string): string {
  return new Date(until).toLocaleString(undefined, {
    weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: readUse24h() ? "h23" : "h12",
  });
}

/** Ask how long; the RFC 3339 UTC expiry, or null when cancelled. */
export async function chooseCiAutopilotUntil(
  chooseOption: Choose,
  promptText: Prompt,
  t: (key: TranslationKey) => string,
): Promise<string | null> {
  const choice = await chooseOption({
    title: t("ciAutopilot.title"),
    body: t("ciAutopilot.hint"),
    untested: "gitPushMcp.ciWatch",
    options: [
      { id: "morning", label: t("ciAutopilot.until8") },
      { id: "hours", label: t("ciAutopilot.for12h") },
      { id: "custom", label: t("ciAutopilot.custom") },
    ],
  });
  if (!choice) return null;
  if (choice === "custom") {
    const time = await promptText({
      title: t("ciAutopilot.customTitle"),
      body: t("ciAutopilot.customHint"),
      label: t("ciAutopilot.customTitle"),
      // A full hour one to two hours away.
      initial: formatTimeOfDay((new Date().getHours() + 2) * 60),
      confirmLabel: t("ciAutopilot.customConfirm"),
      time: true,
    });
    const minutes = time ? parseTimeOfDay(time) : null;
    return minutes === null ? null : nextClockTime(new Date(), minutes).toISOString();
  }
  const now = new Date();
  return (choice === "morning" ? nextEightAm(now) : twelveHoursFrom(now)).toISOString();
}

export function setCiAutopilot(projectId: string, until: string | null): Promise<GitCiAutopilot> {
  return invoke<GitCiAutopilot>("git_autopilot_set", { projectId, until });
}
