/**
 * The host's sign-in version answer (`lib/agents/signInWays`): asked of the
 * backend once, kept briefly, and never anything but today's launch when it
 * cannot be read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { forgetSignInWays, loadSignInWays } from "../../lib/agents/signInWays";
import { signInLaunch } from "../../lib/agents/signInLaunch";

describe("the host's sign-in ways", () => {
  beforeEach(() => {
    forgetSignInWays();
    invoke.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("asks the backend command and keeps the answer for a moment", async () => {
    invoke.mockResolvedValue({ antigravity_login: true });
    const ways = await loadSignInWays();
    expect(invoke).toHaveBeenCalledWith("agent_sign_in_ways");
    expect(signInLaunch("agy", false, ways)).toEqual({ args: ["login", "--no-browser"], exits: true });
    await loadSignInWays();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("asks once for callers that arrive together, and again when the answer is old", async () => {
    vi.useFakeTimers();
    invoke.mockResolvedValue({ antigravity_login: false });
    await Promise.all([loadSignInWays(), loadSignInWays()]);
    expect(invoke).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(31_000);
    invoke.mockResolvedValue({ antigravity_login: true });
    expect(await loadSignInWays()).toEqual({ antigravity_login: true });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("is today's plain launch when the backend cannot say", async () => {
    invoke.mockRejectedValue(new Error("no such command"));
    const ways = await loadSignInWays();
    expect(ways).toEqual({});
    expect(signInLaunch("agy", false, ways)).toEqual({ args: [], exits: false });
  });

  it("takes only a true flag as yes", async () => {
    invoke.mockResolvedValue({ antigravity_login: "yes" });
    expect(await loadSignInWays()).toEqual({ antigravity_login: false });
  });
});
