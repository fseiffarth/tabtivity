# Scheduled prompt: default to 10 min after the limit resets

User request (2026-12-02): in the Scheduled prompts dialog, when the tab's CLI
has hit its usage limit, the default for "Send in" is **10 minutes after the
reset** — for every wrapped CLI, desktop dialog and phone sheet.

## Fixed decisions

1. **Offset is 10 min**, one exported constant `AFTER_RESET_MINUTES = 10`
   in `src/lib/agents/limitResetDefault.ts`.
2. **Only when a limit is actually hit.** A usage panel that merely names a
   future reset is not a hit. "Hit" = (a) an exhaustion notice at the bottom
   of the tab's screen (`limitNoticeReset` in `src/lib/agents/limitHandoff.ts`,
   the same reader auto-continue uses), or (b) the auto-continue store has
   this tab `armed` (`useAgentContinueStore`, `armedAt` already includes its
   own 60 s delay: subtract `CONTINUE_DELAY_MS` to get the reset).
3. **Where the reset time comes from**, first that gives one wins:
   the notice's own `at` → the auto-continue `armedAt − CONTINUE_DELAY_MS` →
   the CLI's usage panel (`readAgentUsage(cmd)` + `nextUsageReset(parseUsageReport(raw), now)`,
   as `AgentContinueHost.arm` does), consulted **only** when (a) holds and the
   notice named no time. A reset in the past or none at all → no default
   (form stays at today's 1 h 0 min).
4. **Anchored, not drifting.** The prefilled form keeps the absolute instant
   `reset + 10 min`: the h/min boxes show the rounded-up delay to it, the line
   under them uses the new key `agentSchedule.inAfterReset`
   (`Sends {value} — {minutes} min after the usage limit resets ({resets})`,
   `{resets}` = the CLI's own words, or the formatted reset time when none),
   and Save stores exactly that instant as the `once` rule. As soon as the user
   edits either box, the form falls back to the ordinary "counted from when you
   save" behaviour. `reset()` after Save re-applies the default if the limit is
   still hit.
5. **Applies to the new-schedule form only.** `beginEdit` keeps the rule's
   own time; a dialog opened with a prefilled `initialMessage` still gets the
   default timing.
6. Untested pill id: `agentSchedule.inAfterReset` (row already added in
   `src/lib/untested.ts`). i18n key already added to en/de/fr/es/it.
   **Implementers do not edit `src/lib/i18n/*` or `src/lib/untested.ts`**; any
   further key goes into the agent's report and the main agent adds it.
7. No new Tauri command unless the phone step proves one is needed (then:
   `cfg_attr` command, `command_class` row, regenerated `commandClasses.ts`,
   per AGENTS.md).

## Agent steps (run in parallel in the shared tree; disjoint files)

| Step | Owner | Files |
|---|---|---|
| A. Desktop | Sonnet implementer 1 | new `src/lib/agents/limitResetDefault.ts`, `src/components/agents/AgentScheduleDialog.tsx`, new tests `src/__tests__/agents/LimitResetDefault.test.ts(x)` |
| B. Every CLI's notice | Sonnet implementer 2 | `src/lib/agents/limitHandoff.ts`, `src/__tests__/**/LimitHandoff.test.ts` |
| C. Phone | Sonnet implementer 3 | `mobile-web/src/screens/ScheduleSheet.tsx`, backend/API files only if needed |
| D. Review | Sonnet reviewer | whole diff of A–C, bugs only |

The main agent runs the gates once at the end and commits.
