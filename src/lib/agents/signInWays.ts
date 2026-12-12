/**
 * Which sign-in launch the host's CLI versions allow, asked of the backend
 * (`agent_sign_in_ways`, `services::agent_registry::sign_in_ways`) and handed
 * to `signInLaunch` as its `ways`. Antigravity's `login --no-browser` exists
 * from 1.5.28 only; the backend reads the version store, and the phone gets the
 * same answer in its status, so no caller guesses a version of its own.
 *
 * A failed or missing answer is `{}`: today's launch.
 */
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { SignInWays } from "./signInLaunch";

/** How long an answer stands. The backend's own store is a day old at most
 *  and refreshes itself; this only spares a call per click. */
const KEEP_MS = 30_000;

let kept: { at: number; ways: SignInWays } | null = null;
let asking: Promise<SignInWays> | null = null;

/** The host's answer, kept for [`KEEP_MS`]; `{}` when it cannot be read. */
export function loadSignInWays(): Promise<SignInWays> {
  if (kept && Date.now() - kept.at < KEEP_MS) return Promise.resolve(kept.ways);
  asking ??= invoke<SignInWays>("agent_sign_in_ways")
    .then((ways) => ({ antigravity_login: ways?.antigravity_login === true }))
    .catch((): SignInWays => ({}))
    .then((ways) => {
      kept = { at: Date.now(), ways };
      return ways;
    })
    .finally(() => {
      asking = null;
    });
  return asking;
}

/** The answer for a component's render: `{}` until it arrives. */
export function useSignInWays(): SignInWays {
  const [ways, setWays] = useState<SignInWays>(() => kept?.ways ?? {});
  useEffect(() => {
    let live = true;
    void loadSignInWays().then((next) => {
      if (live) setWays(next);
    });
    return () => {
      live = false;
    };
  }, []);
  return ways;
}

/** Forget the kept answer (tests). */
export function forgetSignInWays(): void {
  kept = null;
  asking = null;
}
