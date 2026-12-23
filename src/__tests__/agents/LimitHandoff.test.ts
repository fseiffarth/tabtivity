import { describe, expect, it } from "vitest";
import { cliLimitNoticeLine, hasCliLimitNotice, limitNoticeReset, nextLimitCli } from "../../lib/agents/limitHandoff";

describe("CLI limit handoff", () => {
  it("recognizes the live Claude 429 notice and Codex usage exhaustion", () => {
    expect(hasCliLimitNotice("You've hit your 5-hour limit · resets 10:20pm (Europe/Berlin)")).toBe(true);
    expect(hasCliLimitNotice("  ⎿  You've hit your usage limit. Try again later.")).toBe(true);
    expect(hasCliLimitNotice("Usage limit exceeded.")).toBe(true);
  });
  it("ignores low quota, context warnings and quoted discussion", () => {
    for (const text of ["Less than 5% of your weekly limit left", "Context limit reached", "Explain why you've hit your usage limit", '> Example: usage limit exceeded', "Current session: 99% used"]) {
      expect(hasCliLimitNotice(text)).toBe(false);
    }
  });
  it("returns the matched line cleaned of escapes, control and bidi characters and cut at 160", () => {
    expect(cliLimitNoticeLine("working...\n  \u001b[1mYou've hit your 5-hour limit\u202E · resets 10:20pm\u0007\nnext")).toBe("You've hit your 5-hour limit · resets 10:20pm");
    expect(cliLimitNoticeLine(`Usage limit reached ${"y".repeat(300)}`)?.length).toBe(160);
    expect(cliLimitNoticeLine("Context limit reached")).toBeNull();
  });
  const rows = [
    { bin: "claude", label: "Claude", installed: true },
    { bin: "codex", label: "Codex", installed: true },
    { bin: "gemini", label: "Gemini", installed: false },
    { bin: "vibe", label: "Mistral", installed: true },
  ];
  it("uses the configured order and skips missing CLIs", () => {
    expect(nextLimitCli("claude", rows, ["claude", "gemini", "vibe", "codex"], "claude")?.bin).toBe("vibe");
    expect(nextLimitCli("claude", rows, undefined, "claude")?.bin).toBe("codex");
  });
  it("stops at the end without wrapping or guessing an unknown CLI", () => {
    expect(nextLimitCli("vibe", rows, undefined, "claude")).toBeUndefined();
    expect(nextLimitCli("unknown", rows, undefined, "claude")).toBeUndefined();
  });
});

describe("limitNoticeReset", () => {
  /** Tuesday 14:00 local. */
  const NOW = new Date(2026, 8, 1, 14, 0, 0, 0);
  const COMPOSER = ["╭────╮", "│ >  │", "╰────╯", "  ? for shortcuts"];

  it("reads a clock time, and Codex's ordinal date form", () => {
    expect(limitNoticeReset(["■ You've hit your usage limit. Upgrade to Plus (https://example.invalid/pricing), or try again at 4:30 PM.", ...COMPOSER].join("\n"), NOW))
      .toMatchObject({ resets: "4:30 PM", at: new Date(2026, 8, 1, 16, 30) });
    expect(limitNoticeReset("You've hit your usage limit. Try again at Sep 3rd, 2026 9:05 AM.", NOW)?.at)
      .toEqual(new Date(2026, 8, 3, 9, 5));
    expect(limitNoticeReset("You've hit your 5-hour limit · resets 6pm (UTC)", NOW)?.at)
      .toEqual(new Date(Date.UTC(2026, 8, 1, 18, 0)) > NOW ? new Date(Date.UTC(2026, 8, 1, 18, 0)) : new Date(Date.UTC(2026, 8, 2, 18, 0)));
  });

  it("reads a duration, including one wrapped onto the next line", () => {
    expect(limitNoticeReset("Rate limit exceeded. Retry in 2h 5m.", NOW)?.at).toEqual(new Date(NOW.getTime() + 125 * 60_000));
    expect(limitNoticeReset(["Quota exceeded for this model. Please try again", "in 1 hour and 30 minutes.", ...COMPOSER].join("\n"), NOW)?.at)
      .toEqual(new Date(NOW.getTime() + 90 * 60_000));
    expect(limitNoticeReset("Rate limit exceeded, retry in 45s", NOW)?.at).toEqual(new Date(NOW.getTime() + 45_000));
  });

  it("finds a notice without a time, and says it named none", () => {
    expect(limitNoticeReset(["  ⎿  You've hit your usage limit. Try again later.", ...COMPOSER].join("\n"), NOW)).toEqual({ line: "⎿ You've hit your usage limit. Try again later." });
  });

  it("ignores a notice the session has scrolled past, and non-notices", () => {
    const past = ["Usage limit reached. Try again at 4:30 PM.", ...Array.from({ length: 12 }, (_, i) => `line ${i}`)].join("\n");
    expect(limitNoticeReset(past, NOW)).toBeNull();
    expect(limitNoticeReset("Context limit reached", NOW)).toBeNull();
    expect(limitNoticeReset("Explain why you've hit your usage limit at 4:30 PM", NOW)).toBeNull();
  });
});

describe("limitNoticeReset across the wrapped CLIs", () => {
  /** Tuesday 14:00 local, like the block above. */
  const NOW = new Date(2026, 8, 1, 14, 0, 0, 0);
  const COMPOSER = ["", "╭────╮", "│ >  │", "╰────╯", "  ? for shortcuts"];
  const today = (hour: number, minute: number) => new Date(2026, 8, 1, hour, minute);
  const sixPmUtc = new Date(Date.UTC(2026, 8, 1, 18, 0)) > NOW ? new Date(Date.UTC(2026, 8, 1, 18, 0)) : new Date(Date.UTC(2026, 8, 2, 18, 0));

  /**
   * One row per notice a CLI is known to print. `at` is `null` where the notice
   * names no time (the reader must say so, not guess).
   */
  const NOTICES: Array<{ cli: string; screen: string[]; resets?: string; at: Date | null }> = [
    // Claude Code 2.1.333 bundle: `You've hit your ${limit}${" · resets " + time}`, with the limit
    // named `5-hour limit` / `weekly limit` / `Opus limit` / `Sonnet limit` / `Fable limit`
    // (`session limit` from the copy note); `You're out of usage credits` and
    // `You've hit your monthly spend limit · /usage-credits to raise it` name no time.
    { cli: "claude 5-hour", screen: ["  ⎿  You've hit your 5-hour limit · resets 6pm (UTC)"], resets: "6pm (UTC)", at: sixPmUtc },
    { cli: "claude session", screen: ["You've hit your session limit · resets 6:20pm"], resets: "6:20pm", at: today(18, 20) },
    { cli: "claude weekly", screen: ["You've hit your weekly limit · resets Sep 5, 9am (UTC)"], resets: "Sep 5, 9am (UTC)", at: new Date(Date.UTC(2026, 8, 5, 9, 0)) },
    { cli: "claude Opus", screen: ["You've hit your Opus limit · resets 6:20pm"], resets: "6:20pm", at: today(18, 20) },
    { cli: "claude Sonnet", screen: ["You've hit your Sonnet limit · resets 6:20pm"], resets: "6:20pm", at: today(18, 20) },
    { cli: "claude Fable", screen: ["You've hit your Fable limit · resets 6:20pm"], resets: "6:20pm", at: today(18, 20) },
    { cli: "claude monthly spend", screen: ["You've hit your monthly spend limit · /usage-credits to raise it"], at: null },
    { cli: "claude credits", screen: ["You're out of usage credits · /usage-credits to buy more"], at: null },
    // Codex 0.173.0 binary: `You’ve hit your usage limit. Upgrade to Pro (…), visit … to purchase
    // more credits or try again at <time>.`; AgentContinueHost.test.tsx wraps it over two lines.
    { cli: "codex", screen: ["■ You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit", "https://chatgpt.com/settings/usage to purchase more credits or try again at 6:20 PM."], resets: "6:20 PM", at: today(18, 20) },
    // Codex 0.173.0: `You’ve hit your usage limit for <model>. Switch to another model now, or try again at <time>.`
    { cli: "codex per-model", screen: ["■ You’ve hit your usage limit for GPT-6 Sol. Switch to another model now, or try again at 6:20 PM."], resets: "6:20 PM", at: today(18, 20) },
    // Codex 0.173.0: `Usage limit reached. You've reached your usage limit. Increase your limits to continue using codex.`
    { cli: "codex workspace cap", screen: ["Usage limit reached. You've reached your usage limit. Increase your limits to continue using codex."], at: null },
    // OpenCode 2.4.3 bundle: `Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.`
    { cli: "opencode free", screen: ["Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models."], at: null },
    // OpenCode 2.4.3 bundle: `Workspace usage limit reached. Model use is paused until the limit resets.`
    { cli: "opencode workspace", screen: ["Workspace usage limit reached. Model use is paused until the limit resets."], at: null },
    // OpenCode 2.4.3 bundle (provider.go-limit): title `OpenCode Go <window> usage limit reached`, body
    // `Resets <time>. Switch to a free model with /models`; how it renders the time was not seen, a clock time is assumed.
    { cli: "opencode go", screen: ["OpenCode Go 5-hour usage limit reached", "Resets 6:20 PM. Switch to a free model with /models"], resets: "6:20 PM", at: today(18, 20) },
    // OpenCode 2.4.3 bundle: free panel title `Free limit reached`, body `You've used today's free messages. Resets at <time>.`
    { cli: "opencode free panel", screen: ["Free limit reached", "You've used today's free messages. Resets at 6:20 PM."], resets: "6:20 PM", at: today(18, 20) },
    // OpenCode 2.4.3 bundle: `ChatGPT usage limit reached. Check ChatGPT Settings → Usage for details.`
    { cli: "opencode chatgpt", screen: ["ChatGPT usage limit reached. Check ChatGPT Settings → Usage for details."], at: null },
    // Antigravity 1.5.22 binary and changelog: `You have exhausted your quota on this model.`
    { cli: "antigravity", screen: ["You have exhausted your quota on this model."], at: null },
    // Antigravity 1.5.25 binary and changelog: the rolling 5-hour window, no longer retried as transient.
    { cli: "antigravity 5-hour", screen: ["5-hour usage limit reached"], at: null },
    { cli: "antigravity 5-hour third-party", screen: ["5-hour third-party usage limit reached"], at: null },
    // Gemini CLI transcript (src-tauri google_chat.rs test): `You have exhausted your capacity on this model.`
    { cli: "gemini", screen: ["You have exhausted your capacity on this model."], at: null },
    // Vibe 3.2.8 changelog and `vibe-rs` strings, not seen live: the plan's allowance. `✕ Error: ` is
    // how 3.2.8 prefixes a refused turn on screen (`scripts/verify-cli/vibe/notices.py`).
    { cli: "vibe weekly", screen: ["✕ Error: You've used your weekly included Vibe usage · resets Mon 09:00 UTC. Enable pay-as-you-go at", "admin.mistral.ai to keep going."], resets: "Mon 09:00 (UTC)", at: new Date(Date.UTC(2026, 8, 7, 9, 0)) },
    { cli: "vibe monthly", screen: ["You've used your monthly included Vibe usage · resets 1 Oct 09:00 UTC."], resets: "Oct 1, 2026 09:00 (UTC)", at: new Date(Date.UTC(2026, 9, 1, 9, 0)) },
    { cli: "vibe next year", screen: ["You've used your monthly included Vibe usage · resets 1 Jan 09:00 UTC."], resets: "Jan 1, 2027 09:00 (UTC)", at: new Date(Date.UTC(2027, 0, 1, 9, 0)) },
    { cli: "vibe goal card", screen: ["Weekly Vibe limit reached"], at: null },
  ];

  it.each(NOTICES)("finds the $cli notice and places its reset", ({ screen, resets, at }) => {
    const found = limitNoticeReset([...screen, ...COMPOSER].join("\n"), NOW);
    expect(found).not.toBeNull();
    if (at === null) {
      expect(found?.at).toBeUndefined();
      expect(found?.resets).toBeUndefined();
    } else {
      expect(found?.at).toEqual(at);
      expect(found?.resets).toBe(resets);
    }
  });

  it("does not take other CLIs' low-quota, session-cap or transient lines for an exhaustion", () => {
    for (const text of [
      "Running low on Opus 4.1",                                         // OpenCode toast, 2.4.3 bundle
      "Session limit reached",                                           // Copilot 1.0.118: the user's own AI-credit cap, no reset
      "Session limit almost reached",                                    // Copilot 1.0.118
      "Autopilot credit limit reached",                                  // Copilot 1.0.118
      "Rate limits exceeded. Please wait a moment before trying again.", // Vibe 3.2.0: transient, names no time
      "Your account has no credit left. Add credit, then run /goal resume or retry.", // Vibe 3.2.8, API key: nothing resets
      "You've hit your fast limit · resets in 5m",                       // Claude fast mode: the turn goes on with the normal model
      "Your usage will reset after 15:55",                               // not a notice at all
    ]) {
      expect(limitNoticeReset(text, NOW)).toBeNull();
    }
  });
});
