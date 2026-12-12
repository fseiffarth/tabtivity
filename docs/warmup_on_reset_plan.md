# Warm-up on reset — plan

Manage CLIs → Scheduled warm-up gains a second mode: send the warm-up message
as soon as an agent's 5-hour window has run out, so a fresh window is always
open. The existing fixed-times mode stays the default.

## Decisions (user, 2026-12-07)

- **One switch for the card.** Mode is `At set times` / `As soon as the window
  resets`. In reset mode, agents with a usage readout (`agent_usage`:
  Claude, Codex) chain on their resets. Agents without one keep the times.
- **Fixed times are ignored** for reset-chained agents in reset mode.
- **Optional quiet hours, off by default**: "Not between [from]–[to]". When
  they end, the first warm-up goes out, so a 05:00 end does what a 05:00 fixed
  time did.
- **On launch, an idle window is opened straight away** (outside quiet hours).
  Unlike fixed times, where mounting never fires anything.

## How it decides

Reading usage is free (`claude -p /usage` is client-side, Codex's
`account/rateLimits/read` runs no model turn), so the host reads before every
send. It never sends on a guess.

Per agent, a pure step (`lib/agents/agentCronReset.ts`) takes the parsed
panel, `now`, the last send and the quiet hours, and returns *send or not* and
*when to look again*:

1. **Read failed or unparsed** → no send, look again in 30 min.
2. **Open window**: the session meter's reset resolves to `now < R ≤ now + 5 h`
   (+10 min slack) → no send, look again at `R + 2 min`.
   The upper bound matters: `resolveResetAt` rolls a time-only phrase whose
   hour has passed to *tomorrow*, so a stale "Resets 3pm" read at 15:05 would
   otherwise look like a window open for another 24 h.
3. **Idle** (no session meter, no reset, or one outside that range):
   - inside quiet hours → look again when they end;
   - sent less than 30 min ago → look again later (floor);
   - sent, and no open window has been seen since → the readout is not
     showing windows. Fall back to one send per 5 h, still reading every
     30 min. Worst case is a plain 5-hour cadence, never a send per tick;
   - otherwise **send**, look again in 2 min to pick up the new reset.

The last send and the "saw a window since" flag survive a reload
(localStorage, next to the fixed-slot record). The next check does not: a
reload reads at once.

An agent whose readout answers `no_usage_readout` / `unknown_agent` /
`cli_not_installed` is marked *not reset-capable* and runs on the times.

## Where

- `src/lib/agents/agentCron.ts`: `mode`, `quiet` on `AgentCron`; quiet-hour
  helpers; `dueAgentCronRuns` takes a skip set (reset-chained agents).
- `src/lib/agents/agentCronReset.ts`: the pure step and the session-reset pick.
- `src/stores/agentCronReset.ts`: what the host learned per agent (capable,
  next check, known reset) for the panel and the cockpit's Tonight.
- `src/components/layout/AgentCronHost.tsx`: second loop for reset mode;
  same main-window/timer-lease/AI-off gates, sends still serialized.
- `src/components/settings/AgentCronSection.tsx`: mode dropdown, quiet-hours
  row; a reset-chained agent's row says "After each reset" plus the next check.
- `src/lib/cockpit/tonight.ts`: in reset mode a chained agent shows one item at
  its known reset, not its times.

No backend change: `agent_usage` and `agent_warmup` already exist.

## Open / live checks

- What Claude's `/usage` shows with **no** window open (no session line, 0 %
  without a reset, or a stale reset). The step handles all three, but live
  evidence decides whether the fast path or the 5-hour fallback runs.
- Whether Codex reports an idle primary window as a moving `resetsAt`
  (now + 5 h). If so the step waits forever and sends nothing. That fails safe
  but isn't fresh; it would need a `usedPercent == 0` rule verified live.
- Untested pill: `agentCron.resetMode`.

## Signed out (F6 of `docs/cli_new_features_plan.md`, 2026-12-12)

`agent_warmup` pipes the stderr of a CLI in `services::warmup_watch`'s table
(Codex only: 0.176+ ends with `Error: Not logged in…` and exit 1 after about
0.3 s) and answers `Err("signed_out: …")` when the CLI fails within 3 s with
that line; a run still going is "started". The reader drains the pipe for the
whole run, keeps 8 KiB and ends with the child. The only caller is
`runAgentCronWarmup` (both loops of `AgentCronHost`; no headless caller).
`stores/agentCronReset.signedOut` marks the agent (both modes set it; a started
warm-up or a stored login that was missing when it was marked clears it, see
`signedOutToClear`); the row in `AgentCronSection` shows Not signed in and a
Sign in button (`lib/agents/signInTab.ts`). Reset mode leaves a signed-out agent
out of its reads (`resetDueCmds`); the fixed times still try. A signed-out CLI
is not "unsupported": `warmupEndsChaining` stays about the missing recipe.
